import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  CesiumMap,
  Collection,
  OpenlayersMap,
  VcsEvent,
  VectorLayer,
  type Layer,
  type VcsMap,
} from '@vcmap/core';
import type { VcsUiApp } from '@vcmap/ui';
import Feature from 'ol/Feature.js';
import {
  createAddedPlanLayers,
  type AddedPlanLayers,
  type PlanLayerFactories,
} from '../src/addedPlanLayers.js';
import type { Plan, XplanBoxService } from '../src/xplanAPI.js';

function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function createPlan(id: string): Plan {
  const plan = new Feature();
  plan.setId(id);
  return plan as unknown as Plan;
}

type TestApp = {
  layers: Collection<Layer>;
  maps: { activeMap: VcsMap | undefined; mapActivated: VcsEvent<VcsMap> };
};

function createCesiumMap(active: boolean): CesiumMap {
  const map = Object.create(CesiumMap.prototype) as CesiumMap;
  Object.defineProperty(map, 'active', { value: active });
  return map;
}

const cesiumMap = createCesiumMap(true);
/** the active map is set before it is activated, e.g. on startup */
const activatingCesiumMap = createCesiumMap(false);
const olMap = Object.create(OpenlayersMap.prototype) as OpenlayersMap;

describe('addedPlanLayers', () => {
  let app: TestApp;
  let builds: Map<
    string,
    PromiseWithResolvers<Layer | undefined> & { signal: AbortSignal }
  >;
  let create3dLayer: ReturnType<
    typeof vi.fn<PlanLayerFactories['create3dLayer']>
  >;
  let addedPlanLayers: AddedPlanLayers;
  const service: XplanBoxService = 'current';

  function activateMap(map: VcsMap): void {
    app.maps.activeMap = map;
    app.maps.mapActivated.raiseEvent(map);
  }

  /** resolves the 3D build of the plan with a new layer and returns that layer */
  async function finish3dBuild(plan: Plan): Promise<VectorLayer> {
    const layer = new VectorLayer({ name: `${String(plan.getId())}_3d` });
    builds.get(String(plan.getId()))!.resolve(layer);
    await flush();
    return layer;
  }

  beforeEach(() => {
    app = {
      layers: new Collection<Layer>(),
      maps: { activeMap: cesiumMap, mapActivated: new VcsEvent<VcsMap>() },
    };
    builds = new Map();
    create3dLayer = vi.fn<PlanLayerFactories['create3dLayer']>(
      (plan, _service, signal) => {
        // not Promise.withResolvers, which is not supported by Node 20
        let resolve!: (value: Layer | undefined) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<Layer | undefined>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        builds.set(String(plan.getId()), { promise, resolve, reject, signal });
        return promise;
      },
    );
    addedPlanLayers = createAddedPlanLayers(app as unknown as VcsUiApp, {
      create2dLayer: (plan): Layer =>
        new VectorLayer({ name: `${String(plan.getId())}_2d` }),
      create3dLayer,
    });
  });

  afterEach(() => {
    addedPlanLayers.destroy();
  });

  describe('adding a plan', () => {
    it('should add and activate the 2D layer', async () => {
      addedPlanLayers.add(createPlan('a'), service);
      await flush();
      const layer2d = app.layers.getByKey('a_2d');
      expect(layer2d).to.exist;
      expect(layer2d!.active).to.be.true;
    });

    it('should add the 3D layer inactive, once it is created', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      expect(app.layers.getByKey('a_3d')).to.be.undefined;
      const layer3d = await finish3dBuild(plan);
      expect(app.layers.has(layer3d)).to.be.true;
      expect(layer3d.active).to.be.false;
    });

    it('should activate the 3D layer once it is created, if requested while loading', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.setActivate3d(plan, true);
      const layer3d = await finish3dBuild(plan);
      expect(layer3d.active).to.be.true;
    });

    it('should defer the 3D layer creation until a CesiumMap is activated', async () => {
      activateMap(olMap);
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.setActivate3d(plan, true);
      expect(create3dLayer).not.toHaveBeenCalled();
      activateMap(olMap);
      expect(create3dLayer).not.toHaveBeenCalled();
      activateMap(cesiumMap);
      expect(create3dLayer).toHaveBeenCalledOnce();
      const layer3d = await finish3dBuild(plan);
      expect(layer3d.active).to.be.true;
      activateMap(cesiumMap);
      expect(create3dLayer).toHaveBeenCalledOnce();
    });

    it('should defer the 3D layer creation, while the active CesiumMap is still activating', async () => {
      addedPlanLayers.destroy();
      app.maps.activeMap = activatingCesiumMap;
      addedPlanLayers = createAddedPlanLayers(app as unknown as VcsUiApp, {
        create2dLayer: (plan): Layer =>
          new VectorLayer({ name: `${String(plan.getId())}_2d` }),
        create3dLayer,
      });
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.setActivate3d(plan, true);
      expect(create3dLayer).not.toHaveBeenCalled();
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.true;
      activateMap(cesiumMap);
      expect(create3dLayer).toHaveBeenCalledOnce();
      const layer3d = await finish3dBuild(plan);
      expect(layer3d.active).to.be.true;
    });

    it('should defer the 3D layer creation, after switching from a CesiumMap to another map', () => {
      activateMap(olMap);
      addedPlanLayers.add(createPlan('a'), service);
      expect(create3dLayer).not.toHaveBeenCalled();
      activateMap(cesiumMap);
      expect(create3dLayer).toHaveBeenCalledOnce();
    });

    it('should not add a 3D layer, if the plan has no 3D features', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      builds.get('a')!.resolve(undefined);
      await flush();
      expect([...app.layers].map((l) => l.name)).to.have.members(['a_2d']);
    });

    it('should not throw, if the 3D layer creation fails', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      builds.get('a')!.reject(new Error('test'));
      await flush();
      expect(app.layers.getByKey('a_3d')).to.be.undefined;
    });

    it('should retry a failed 3D layer creation on the next CesiumMap activation', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.setActivate3d(plan, true);
      builds.get('a')!.reject(new Error('test'));
      await flush();
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.true;
      activateMap(olMap);
      activateMap(cesiumMap);
      expect(create3dLayer).toHaveBeenCalledTimes(2);
      const layer3d = await finish3dBuild(plan);
      expect(layer3d.active).to.be.true;
    });
  });

  describe('removing a plan', () => {
    it('should remove and destroy its layers', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      const layer2d = app.layers.getByKey('a_2d')!;
      const layer3d = await finish3dBuild(plan);
      addedPlanLayers.remove(plan);
      expect(app.layers.size).to.equal(0);
      expect(layer2d.isDestroyed).to.be.true;
      expect(layer3d.isDestroyed).to.be.true;
    });

    it('should cancel a running 3D layer creation and discard its layer', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.setActivate3d(plan, true);
      const { signal } = builds.get('a')!;
      addedPlanLayers.remove(plan);
      expect(signal.aborted).to.be.true;
      const layer3d = await finish3dBuild(plan);
      expect(app.layers.size).to.equal(0);
      expect(layer3d.isDestroyed).to.be.true;
      expect(layer3d.active).to.be.false;
    });

    it('should cancel a deferred 3D layer creation', () => {
      activateMap(olMap);
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.remove(plan);
      activateMap(cesiumMap);
      expect(create3dLayer).not.toHaveBeenCalled();
    });

    it('should not be affected by the canceled creation, if the plan is added again', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      const firstBuild = builds.get('a')!;
      addedPlanLayers.remove(plan);
      addedPlanLayers.add(plan, service);
      firstBuild.resolve(new VectorLayer({ name: 'a_3d' }));
      await flush();
      expect(app.layers.getByKey('a_3d')).to.be.undefined;
      const layer3d = await finish3dBuild(plan);
      expect(app.layers.has(layer3d)).to.be.true;
    });
  });

  describe('areAll3dLayersActive', () => {
    it('should be false without added plans', () => {
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.false;
    });

    it('should reflect the requested activation, while the 3D layer is loading', () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.false;
      addedPlanLayers.setActivate3d(plan, true);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.true;
    });

    it('should reflect the requested activation, while the 3D layer creation is deferred', () => {
      activateMap(olMap);
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.setActivate3d(plan, true);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.true;
    });

    it('should reflect the layer state, once the 3D layer is created', async () => {
      const plan = createPlan('a');
      addedPlanLayers.add(plan, service);
      addedPlanLayers.setActivate3d(plan, true);
      const layer3d = await finish3dBuild(plan);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.true;
      layer3d.deactivate();
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.false;
    });

    it('should be false, if only some 3D layers are active', async () => {
      const planA = createPlan('a');
      const planB = createPlan('b');
      addedPlanLayers.add(planA, service);
      addedPlanLayers.add(planB, service);
      addedPlanLayers.setActivate3d(planA, true);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.false;
      await finish3dBuild(planA);
      await finish3dBuild(planB);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.false;
    });

    it('should ignore plans without 3D features', async () => {
      const planA = createPlan('a');
      const planB = createPlan('b');
      addedPlanLayers.add(planA, service);
      addedPlanLayers.add(planB, service);
      addedPlanLayers.setActivate3d(planA, true);
      builds.get('b')!.resolve(undefined);
      await finish3dBuild(planA);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.true;
      addedPlanLayers.remove(planA);
      expect(addedPlanLayers.areAll3dLayersActive()).to.be.false;
    });
  });

  describe('destroy', () => {
    it('should remove all layers and cancel all pending 3D layer creations', async () => {
      const planA = createPlan('a');
      const planB = createPlan('b');
      addedPlanLayers.add(planA, service);
      addedPlanLayers.add(planB, service);
      await finish3dBuild(planA);
      const { signal } = builds.get('b')!;
      addedPlanLayers.destroy();
      expect(app.layers.size).to.equal(0);
      expect(signal.aborted).to.be.true;
      await finish3dBuild(planB);
      expect(app.layers.size).to.equal(0);
    });

    it('should no longer create deferred 3D layers', () => {
      activateMap(olMap);
      addedPlanLayers.add(createPlan('a'), service);
      addedPlanLayers.destroy();
      activateMap(cesiumMap);
      expect(create3dLayer).not.toHaveBeenCalled();
    });
  });
});
