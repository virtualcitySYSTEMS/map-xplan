import {
  alreadyTransformedToMercator,
  enforceEndingVertex,
  Extent,
  type ExtentOptions,
  mercatorProjection,
  type Projection,
  wgs84Projection,
} from '@vcmap/core';
import {
  and,
  bbox,
  equalTo,
  greaterThanOrEqualTo,
  like,
  or,
} from 'ol/format/filter.js';
import type Filter from 'ol/format/filter/Filter.js';
import WFSFormat from 'ol/format/WFS.js';
import GeoJSONFormat, {
  type GeoJSONMultiPolygon,
  type GeoJSONPolygon,
} from 'ol/format/GeoJSON.js';
import type { FeatureCollection } from 'geojson';
import type { Feature } from 'ol';
import { MultiPolygon, Point, Polygon } from 'ol/geom';
import { is, ofLiteralType } from '@vcsuite/check';
import { getLogger } from '@vcsuite/logger';
import { area as getArea } from '@turf/area';
import { intersect } from '@turf/intersect';
import { type CesiumTerrainProvider } from '@vcmap-cesium/engine';
import pgk from '../package.json';
import { createCubes } from './createCubes.js';
import type {
  CubeCreationOptions,
  Gegenstand,
  PlanArt,
  PlanKeyAttribute,
  VegetationCreationOptions,
  XpRechtsstand,
} from './defaultOptions';

export const xplanFeatureTypeSymbol: unique symbol = Symbol('XplanFeatureType');
const PLANINHALT_FEATURE_TYPE = [
  'BP_BaugebietsTeilFlaeche',
  'BP_UeberbaubareGrundstuecksFlaeche',
  'BP_AnpflanzungBindungErhaltung',
] as const;

const FEATURE_TYPE = [...PLANINHALT_FEATURE_TYPE, 'BP_Plan'] as const;

export const SUPPORTED_XPLAN_VERSIONS = ['5.2', '5.3', '5.4', '6.0'] as const;

export type XplanVersion = (typeof SUPPORTED_XPLAN_VERSIONS)[number];

/**
 * The services of the xPlanBox. A plan id is assumed to be unique across all services: a plan is moved between the
 * services (e.g. from current to archive) and does not exist in two of them at the same time. Several places therefore
 * identify a plan by its id alone, without its service, e.g. the service lookup in the context menu, the layer names
 * (`${id}_2d` / `${id}_3d`), the clipping polygons of the 'hide existing buildings' action and its destroy callbacks.
 * The same id in two services is not an expected case and is not handled.
 */
export const XPLAN_BOX_SERVICES = ['pre', 'current', 'archive'] as const;

export type XplanBoxService = (typeof XPLAN_BOX_SERVICES)[number];

export const SUPPORTED_XPLAN_BOX_VERSIONS = [7, 8, 9] as const;

export type XplanBoxVersion = (typeof SUPPORTED_XPLAN_BOX_VERSIONS)[number];

/**
 * Web context paths of the xPlanBox services, relative to the xPlanBox base URL.
 * They depend on how the services are deployed, not on the xPlanBox version.
 */
export type XplanBoxServicePaths = {
  synWfs: string;
  wfs: string;
  wms: string;
};

export type PlanAPI = {
  type: (typeof FEATURE_TYPE)[3];
  /** the service the plan was fetched from */
  service: XplanBoxService;
  xplanVersion: (typeof SUPPORTED_XPLAN_VERSIONS)[number];
  getByIdUrl: string;
  wmsUrl: string;
};

export type Plan = Feature<Polygon | MultiPolygon> & {
  [xplanFeatureTypeSymbol]: PlanAPI;
};

export type SortOrder = 'ASC' | 'DESC';

export type PlanQuery = {
  bbox?: ExtentOptions;
  gemeinde?: string;
  // fuzzy
  name?: string;
  // exact, see getPlanKey
  keys?: { attribute: PlanKeyAttribute; values: string[] };
  // prefix
  number?: string;
  // exact
  rechtsstand?: string[];
  // exact
  planArt?: PlanArt[];
  // gte
  inkrafttretensDatum?: Date;
  count?: number;
  startIndex?: number;
  sortBy?: string;
  sortOrder?: SortOrder;
};

export type PlaninhaltType = (typeof PLANINHALT_FEATURE_TYPE)[number];
export type Planinhalt<T extends PlaninhaltType> = {
  type: T;
  feature: Feature<Polygon | MultiPolygon>;
};

export type GrundstueckIntersection = {
  baugebiet: Planinhalt<'BP_BaugebietsTeilFlaeche'>;
  grundstueck?: Planinhalt<'BP_UeberbaubareGrundstuecksFlaeche'>;
  geometry: Polygon | MultiPolygon;
};

export const XPLAN_NS: Record<XplanVersion, string> = Object.freeze({
  // eslint-disable-next-line @typescript-eslint/naming-convention
  '5.2': 'http://www.xplanung.de/xplangml/5/2',
  // eslint-disable-next-line @typescript-eslint/naming-convention
  '5.3': 'http://www.xplanung.de/xplangml/5/3',
  // eslint-disable-next-line @typescript-eslint/naming-convention
  '5.4': 'http://www.xplanung.de/xplangml/5/4',
  // eslint-disable-next-line @typescript-eslint/naming-convention
  '6.0': 'http://www.xplanung.de/xplangml/6/0',
});

const SYN_WFS_NS = 'http://www.deegree.org/xplanung/1/0';
const WFS_20_NS = 'http://www.opengis.net/wfs/2.0';
const FES_NS = 'http://www.opengis.net/fes/2.0';

let synWfsFormat: WFSFormat | undefined;
export function getSynWFSFormat(): WFSFormat {
  if (!synWfsFormat) {
    synWfsFormat = new WFSFormat({
      featureNS: { xplan: SYN_WFS_NS },
      featureType: [...FEATURE_TYPE.map((t) => `xplan:${t}`)],
      version: '2.0.0',
    });
  }
  return synWfsFormat;
}

function getWFSFormat(
  xplanVersion: XplanVersion,
  featureType: PlaninhaltType,
): WFSFormat {
  return new WFSFormat({
    featureNS: { xplan: XPLAN_NS[xplanVersion] },
    featureType: `xplan:${featureType}`,
    version: '2.0.0',
  });
}

let geojsonFormat: GeoJSONFormat | undefined;
function getGeojsonFormat(): GeoJSONFormat {
  if (!geojsonFormat) {
    geojsonFormat = new GeoJSONFormat({});
  }
  return geojsonFormat;
}

/**
 * Normalizes a plan key value: trimmed non-empty strings and finite numbers (e.g. numeric keys of the xPlanBox, which
 * may also be written as numbers in a handwritten URL) are keys. Returns undefined otherwise.
 */
export function toPlanKey(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return undefined;
}

/**
 * Returns the key of the plan, which identifies it within its service, e.g. in the plugin state: the value of the given
 * attribute (see PlanKeyAttribute). Plans can be queried by their keys, see PlanQuery.keys. Returns undefined, if the
 * plan has no value for the attribute.
 */
export function getPlanKey(
  plan: Plan,
  attribute: PlanKeyAttribute,
): string | undefined {
  return toPlanKey(plan.get(attribute));
}

/**
 * Matches any of the given values (OR of equalTo comparisons). values must not be empty.
 */
function anyEqualTo(property: string, values: string[]): Filter {
  const comparisons = values.map((value) => equalTo(property, value));
  return comparisons.length > 1 ? or(...comparisons) : comparisons[0];
}

function createFilter(query: PlanQuery): Filter | undefined {
  const filters: Filter[] = [];
  if (query.gemeinde) {
    filters.push(
      like(
        'xplan:gemeinde',
        // TODO: GIBT ES IMMER EINEN ORTSTEIL??
        `*Gemeinde: *${query.gemeinde}*Ortsteil*`,
        undefined,
        undefined,
        undefined,
        false,
      ),
    );
  }
  if (query.name) {
    filters.push(
      like(
        'xplan:name',
        `*${query.name}*`,
        undefined,
        undefined,
        undefined,
        false,
      ),
    );
  }
  if (query.keys?.values.length) {
    filters.push(
      anyEqualTo(`xplan:${query.keys.attribute}`, query.keys.values),
    );
  }
  if (query.bbox) {
    const bboxExtent = new Extent(query.bbox);
    filters.push(
      bbox(
        'xplan:raeumlicherGeltungsbereich',
        bboxExtent.getCoordinatesInProjection(wgs84Projection),
        'EPSG:4326',
      ),
    );
  }
  if (query.number) {
    filters.push(
      like(
        'xplan:nummer',
        `*${query.number}*`,
        undefined,
        undefined,
        undefined,
        false,
      ),
    );
  }
  if (query.rechtsstand?.length) {
    filters.push(anyEqualTo('xplan:rechtsstand', query.rechtsstand));
  }
  if (query.planArt?.length) {
    filters.push(anyEqualTo('xplan:planArt', query.planArt));
  }
  if (query.inkrafttretensDatum) {
    filters.push(
      greaterThanOrEqualTo(
        'xplan:inkrafttretensDatum',
        query.inkrafttretensDatum
          .toISOString()
          .substring(0, 10) as unknown as number, // ol expects a number
      ),
    );
  }

  if (filters.length === 0) {
    return undefined;
  }

  if (filters.length === 1) {
    return filters[0];
  }

  return and(...filters);
}

function addSort(
  request: Node,
  sortBy: string,
  sortOrder: SortOrder = 'ASC',
): void {
  const doc = request.ownerDocument!;
  const queryEl = request.firstChild!;
  const sortByEl = doc.createElementNS(FES_NS, 'fes:SortBy');
  const sortPropEl = doc.createElementNS(FES_NS, 'fes:SortProperty');
  const valRefEl = doc.createElementNS(FES_NS, 'fes:ValueReference');
  valRefEl.textContent = `xplan:${sortBy}`;
  const sortOrderEl = doc.createElementNS(FES_NS, 'fes:SortOrder');
  sortOrderEl.textContent = sortOrder;
  sortPropEl.appendChild(valRefEl);
  sortPropEl.appendChild(sortOrderEl);
  sortByEl.appendChild(sortPropEl);
  queryEl.insertBefore(sortByEl, queryEl.firstChild);
}

function createGetFeaturesRequest(query: PlanQuery, hits?: boolean): string {
  const wfsFormat = getSynWFSFormat();

  const getFeatures = wfsFormat.writeGetFeature({
    featureNS: SYN_WFS_NS,
    featurePrefix: 'xplan',
    featureTypes: ['BP_Plan'],
    outputFormat: 'application/gml+xml; version=3.2',
    count: query.count,
    startIndex: query.startIndex,
    filter: createFilter(query),
    resultType: hits ? 'hits' : undefined,
  });

  if (query.sortBy) {
    addSort(getFeatures, query.sortBy, query.sortOrder);
  }
  return new XMLSerializer().serializeToString(getFeatures);
}

function getServiceSuffix(xplanBoxService: XplanBoxService): string {
  if (xplanBoxService === 'current') {
    return '';
  }
  return xplanBoxService;
}

/**
 * Builds a service URL from a base URL, path segments and query parameters.
 * Leading and trailing slashes of the segments are removed, inner slashes are kept.
 * Characters which are not valid in a path (e.g. space, ?, #) are percent-encoded.
 * A query string on the base URL is preserved, the given params are appended to it.
 * Relative base URLs are resolved against the current location.
 */
export function buildUrl(
  base: string,
  segments: string[],
  params: Record<string, string> = {},
): string {
  const url = new URL(base, window.location.href);
  url.pathname = [
    url.pathname.replace(/\/+$/, ''),
    ...segments.map((s) => s.replace(/^\/+|\/+$/g, '')),
  ].join('/');
  Object.entries(params).forEach(([k, v]) => {
    url.searchParams.set(k, v);
  });
  return url.toString();
}

export function getSynwfsUrl(
  xplanBoxUrl: string,
  paths: XplanBoxServicePaths,
  service: XplanBoxService,
): string {
  return buildUrl(xplanBoxUrl, [
    paths.synWfs,
    'services',
    `xplansynwfs${getServiceSuffix(service)}`,
  ]);
}

export function getPlanUrl(
  xplanBoxUrl: string,
  paths: XplanBoxServicePaths,
  service: XplanBoxService,
  xplanVersion: XplanVersion,
  name: string,
): string {
  return buildUrl(
    xplanBoxUrl,
    [
      paths.wfs,
      'services',
      `wfs${xplanVersion.replace(/\./, '')}${getServiceSuffix(service)}`,
    ],
    {
      service: 'WFS',
      version: '2.0.0',
      request: 'GetFeature',
      resolvedepth: '*',
      resolve: 'all',
      // eslint-disable-next-line @typescript-eslint/naming-convention
      StoredQuery_ID: 'urn:ogc:def:query:OGC-WFS::PlanName',
      planName: name,
    },
  );
}

export function getPlanWMSUrl(
  xplanBoxUrl: string,
  paths: XplanBoxServicePaths,
  service: XplanBoxService,
  name: string,
): string {
  return buildUrl(xplanBoxUrl, [
    paths.wms,
    'services',
    `planwerkwms${getServiceSuffix(service)}`,
    'planname',
    encodeURIComponent(name.replace(/\//g, '')),
  ]);
}

export async function getHits(
  xplanBoxUrl: string,
  paths: XplanBoxServicePaths,
  service: XplanBoxService,
  query: PlanQuery,
): Promise<number> {
  const serverUrl = getSynwfsUrl(xplanBoxUrl, paths, service);
  const getFeature = createGetFeaturesRequest(
    {
      ...query,
      startIndex: 0,
    },
    true,
  );
  const response = await fetch(serverUrl, {
    method: 'POST',
    headers: {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      'Content-Type': 'application/xml',
    },
    body: getFeature,
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch plan features: ${response.statusText}`);
  }

  const planDocument = new DOMParser().parseFromString(
    await response.text(),
    'application/xml',
  );

  const numberOfFeatures =
    planDocument.documentElement.getAttribute('numberMatched');
  if (numberOfFeatures) {
    const parsed = parseInt(numberOfFeatures, 10);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  throw new Error('Failed to parse numberOfFeatures from response');
}

export type PlanFeatureHooks = {
  onUnsupportedXplanVersion?: (plan: Plan) => void;
  onErrorReadingFeatures?: () => void;
};

/**
 * Fetches the plans matching the query. The returned plan geometries are transformed from the
 * dataProjection to mercator and marked as such, so layers will not transform them again.
 */
export async function getPlanFeatures(
  xplanBoxUrl: string,
  paths: XplanBoxServicePaths,
  service: XplanBoxService,
  query: PlanQuery,
  dataProjection: Projection,
  hooks?: PlanFeatureHooks,
  signal?: AbortSignal,
): Promise<Plan[]> {
  const serverUrl = getSynwfsUrl(xplanBoxUrl, paths, service);
  const getFeature = createGetFeaturesRequest(query);
  const response = await fetch(serverUrl, {
    method: 'POST',
    headers: {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      'Content-Type': 'application/xml',
    },
    body: getFeature,
    signal,
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch plan features: ${response.statusText}`);
  }

  const planDocument = new DOMParser().parseFromString(
    await response.text(),
    'application/xml',
  );

  let features: Feature[] = [];
  try {
    features = getSynWFSFormat().readFeatures(planDocument);
  } catch (error) {
    hooks?.onErrorReadingFeatures?.();
    getLogger(pgk.name).error('Error parsing plan document features', error);
  }

  return features
    .map((f: Feature): Plan | undefined => {
      const type = f.getGeometry()?.getType();
      if (type === 'Polygon' || type === 'MultiPolygon') {
        const plan = f as Plan;
        const xplanVersion = plan.get('xpVersion');
        if (!is(xplanVersion, ofLiteralType(SUPPORTED_XPLAN_VERSIONS))) {
          getLogger(pgk.name).warning(
            `Unsupported XPlan version: ${xplanVersion}, expected one of ${SUPPORTED_XPLAN_VERSIONS.join(
              ', ',
            )}`,
          );
          hooks?.onUnsupportedXplanVersion?.(plan);
          return undefined;
        }

        const name = plan.get('name');
        if (!is(name, String)) {
          getLogger(pgk.name).warning(
            `Plan feature ${f.getId()} has no valid name`,
          );
          return undefined;
        }

        const geometry = plan.getGeometry()!;
        geometry.transform(dataProjection.proj, mercatorProjection.proj);
        geometry[alreadyTransformedToMercator] = true;

        plan[xplanFeatureTypeSymbol] = {
          type: 'BP_Plan',
          service,
          xplanVersion,
          getByIdUrl: getPlanUrl(
            xplanBoxUrl,
            paths,
            service,
            xplanVersion,
            name,
          ),
          wmsUrl: getPlanWMSUrl(xplanBoxUrl, paths, service, name),
        };
        return plan;
      }

      return undefined;
    })
    .filter((f): f is Plan => !!f);
}

function enforceEndingVertexInPolygon(polygon: Polygon): void {
  const rings = polygon.getCoordinates();
  rings.forEach((ring) => {
    enforceEndingVertex(ring);
  });
  polygon.setCoordinates(rings);
}

function getGeojsonPolyongs(
  feature: Feature<Polygon | MultiPolygon>,
): GeoJSONPolygon[] {
  const gjFormat = getGeojsonFormat();
  const geom = feature
    .getGeometry()
    ?.clone()
    ?.transform(mercatorProjection.proj, wgs84Projection.proj);

  if (geom instanceof MultiPolygon) {
    return geom.getPolygons().map((p): GeoJSONPolygon => {
      enforceEndingVertexInPolygon(p);
      return gjFormat.writeGeometryObject(p) as GeoJSONPolygon;
    });
  } else if (geom instanceof Polygon) {
    enforceEndingVertexInPolygon(geom);
    return [gjFormat.writeGeometryObject(geom) as GeoJSONPolygon];
  }

  return [];
}

function makeFeatureCollection(
  ...polygon: GeoJSONPolygon[]
): FeatureCollection<GeoJSONPolygon> {
  return {
    type: 'FeatureCollection',
    features: polygon.map((p) => ({
      type: 'Feature',
      geometry: p,
      properties: {},
    })),
  };
}

function createOlGeometry(
  polygon: GeoJSONPolygon | GeoJSONMultiPolygon,
): Polygon | MultiPolygon {
  const gjFormat = getGeojsonFormat();
  const geom = gjFormat.readGeometry(polygon, {
    dataProjection: wgs84Projection.proj,
    featureProjection: mercatorProjection.proj,
  });
  if (geom instanceof Polygon || geom instanceof MultiPolygon) {
    return geom;
  }
  throw new Error('Invalid geometry type');
}

function intersectGrundstuecke(
  baugebiets: Planinhalt<'BP_BaugebietsTeilFlaeche'>[],
  grundstuecks: Planinhalt<'BP_UeberbaubareGrundstuecksFlaeche'>[],
): GrundstueckIntersection[] {
  const assignedBaugebiets = new Set<Planinhalt<'BP_BaugebietsTeilFlaeche'>>();
  const baugebietsGeometries: {
    polygon: GeoJSONPolygon;
    baugebiet: Planinhalt<'BP_BaugebietsTeilFlaeche'>;
  }[] = baugebiets.flatMap((baugebiet) =>
    getGeojsonPolyongs(baugebiet.feature).map((polygon) => ({
      polygon,
      baugebiet,
    })),
  );

  const intersections: GrundstueckIntersection[] = [];

  grundstuecks.forEach((g) => {
    getGeojsonPolyongs(g.feature).forEach((p) => {
      let unassignedArea = getArea(p);
      const minArea = unassignedArea * 0.05;
      let currentBaugebietGeometryIndex = 0;
      while (
        unassignedArea > minArea &&
        currentBaugebietGeometryIndex < baugebietsGeometries.length
      ) {
        const bg = baugebietsGeometries[currentBaugebietGeometryIndex];
        const intersection = intersect(makeFeatureCollection(bg.polygon, p));
        if (intersection) {
          const intersectionArea = getArea(intersection);
          if (intersectionArea >= minArea) {
            intersections.push({
              baugebiet: bg.baugebiet,
              grundstueck: g,
              geometry: createOlGeometry(intersection.geometry),
            });
            assignedBaugebiets.add(bg.baugebiet);
          }
          unassignedArea -= intersectionArea;
        }
        currentBaugebietGeometryIndex += 1;
      }
      if (
        currentBaugebietGeometryIndex === baugebietsGeometries.length &&
        unassignedArea > minArea
      ) {
        getLogger(pgk.name).warning(
          `Grundstueck ${g.feature.getId()} was not fully assigned to a Baugebiet, unassigned area: ${unassignedArea} m²`,
        );
      }
    });
  });

  if (assignedBaugebiets.size !== baugebiets.length) {
    getLogger(pgk.name).warning(
      `Not all Baugebiets were assigned a Grundstueck, ${baugebiets.length} Baugebiets, ${assignedBaugebiets.size} assigned`,
    );
    baugebietsGeometries.forEach((bg) => {
      if (!assignedBaugebiets.has(bg.baugebiet)) {
        intersections.push({
          baugebiet: bg.baugebiet,
          geometry: createOlGeometry(bg.polygon),
        });
      }
    });
  }

  return intersections;
}

async function loadCubes(
  additionalObject: Element,
  xplanVersion: XplanVersion,
  terrainProvider: CesiumTerrainProvider,
  dataProjection: Projection,
  options: CubeCreationOptions,
  hooks?: { onUnassignedGrundstuecke?: () => void },
): Promise<Feature<Polygon | MultiPolygon>[]> {
  const baugebiete = getWFSFormat(xplanVersion, 'BP_BaugebietsTeilFlaeche')
    .readFeatures(additionalObject.children[0], {
      dataProjection: dataProjection.proj,
      featureProjection: mercatorProjection.proj,
    })
    .map((feature) => {
      const geometry = feature.getGeometry();
      const geometryType = geometry?.getType();
      if (geometryType !== 'Polygon' && geometryType !== 'MultiPolygon') {
        getLogger(pgk.name).error(
          'Invalid geometry type for Baugebiet:',
          geometryType,
        );
        return undefined;
      }
      const baugebiet: Planinhalt<'BP_BaugebietsTeilFlaeche'> = {
        type: 'BP_BaugebietsTeilFlaeche',
        feature: feature as Feature<Polygon>,
      };
      return baugebiet;
    })
    .filter((f) => !!f);

  const grundstuecke = getWFSFormat(
    xplanVersion,
    'BP_UeberbaubareGrundstuecksFlaeche',
  )
    .readFeatures(additionalObject.children[0], {
      dataProjection: dataProjection.proj,
      featureProjection: mercatorProjection.proj,
    })
    .map((feature) => {
      const geometry = feature.getGeometry();
      const geometryType = geometry?.getType();
      if (geometryType !== 'Polygon' && geometryType !== 'MultiPolygon') {
        return undefined;
      }
      const grundstueck: Planinhalt<'BP_UeberbaubareGrundstuecksFlaeche'> = {
        type: 'BP_UeberbaubareGrundstuecksFlaeche',
        feature: feature as Feature<Polygon>,
      };
      return grundstueck;
    })
    .filter((f) => !!f);

  const intersections = intersectGrundstuecke(baugebiete, grundstuecke);

  if (grundstuecke.length && !intersections.length) {
    hooks?.onUnassignedGrundstuecke?.();
  }
  return Promise.all(
    intersections.map((intersection) =>
      createCubes(intersection, terrainProvider, options),
    ),
  );
}

function loadVegetation(
  additionalObject: Element,
  xplanVersion: XplanVersion,
  dataProjection: Projection,
  options: VegetationCreationOptions[],
  defaultVegetationModelUrl?: string,
): Feature<Point>[] {
  const optionsByGegenstand = new Map<Gegenstand, VegetationCreationOptions>();
  options.forEach((option) => {
    if (!optionsByGegenstand.has(option.gegenstand)) {
      optionsByGegenstand.set(option.gegenstand, option);
    }
  });

  return getWFSFormat(xplanVersion, 'BP_AnpflanzungBindungErhaltung')
    .readFeatures(additionalObject.children[0], {
      dataProjection: dataProjection.proj,
      featureProjection: mercatorProjection.proj,
    })
    .filter((f): f is Feature<Point> => {
      if (!(f.getGeometry() instanceof Point)) {
        return false;
      }
      const gegenstandValue = f.get('gegenstand') as
        | undefined
        | Gegenstand
        | Gegenstand[];
      const gegenstaende = Array.isArray(gegenstandValue)
        ? gegenstandValue
        : [gegenstandValue];
      const matchingGegenstand = gegenstaende
        .filter((g): g is Gegenstand => g != null && optionsByGegenstand.has(g))
        // use the one with smallest number: "Baeume" (1000) >> "Straeucher" (2000)
        .sort()[0];
      if (!matchingGegenstand) {
        return false;
      }
      const option = optionsByGegenstand.get(matchingGegenstand)!;

      const rechtsstand = (f.get('rechtsstand') || 'EMPTY') as XpRechtsstand;
      if (!option.rechtsstand.includes(rechtsstand)) {
        return false;
      }

      const modelUrl = option.modelUrl ?? defaultVegetationModelUrl;
      if (modelUrl) {
        f.set('olcs_modelUrl', modelUrl);
      }
      return true;
    });
}

export async function load3dFeatures(
  plan: Plan,
  terrainProvider: CesiumTerrainProvider,
  dataProjection: Projection,
  cubeOptions: CubeCreationOptions,
  vegetationOptions?: VegetationCreationOptions[],
  defaultVegetationModelUrl?: string,
  hooks?: { onUnassignedGrundstuecke?: () => void },
  signal?: AbortSignal,
): Promise<{
  cubes: Feature<Polygon | MultiPolygon>[];
  vegetation: Feature<Point>[];
}> {
  const resultFeatures: {
    cubes: Feature<Polygon | MultiPolygon>[];
    vegetation: Feature<Point>[];
  } = { cubes: [], vegetation: [] };
  const response = await fetch(plan[xplanFeatureTypeSymbol].getByIdUrl, {
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Failed to load the plan ${plan.getId()}: ${response.status} ${response.statusText}`,
    );
  }
  const planXMLString = await response.text();
  // the cube creation samples the terrain, which cannot be aborted
  signal?.throwIfAborted();
  const planXML = new DOMParser().parseFromString(
    planXMLString,
    'application/xml',
  );
  const additionalObject = planXML.getElementsByTagNameNS(
    WFS_20_NS,
    'additionalObjects',
  );
  if (!additionalObject[0]) {
    return resultFeatures;
  }
  const { xplanVersion } = plan[xplanFeatureTypeSymbol];

  resultFeatures.cubes = await loadCubes(
    additionalObject[0],
    xplanVersion,
    terrainProvider,
    dataProjection,
    cubeOptions,
    hooks,
  );

  if (vegetationOptions?.length) {
    const vegetation = loadVegetation(
      additionalObject[0],
      xplanVersion,
      dataProjection,
      vegetationOptions,
      defaultVegetationModelUrl,
    );
    resultFeatures.vegetation = vegetation;
  }

  return resultFeatures;
}
