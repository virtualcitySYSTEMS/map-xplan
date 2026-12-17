import {
  NotificationType,
  type CollectionManager,
  type PluginConfigEditor,
  type VcsPlugin,
  type VcsUiApp,
} from '@vcmap/ui';
import {
  markVolatile,
  moduleIdSymbol,
  Projection,
  VcsEvent,
  volatileModuleId,
  type VectorLayer,
} from '@vcmap/core';
import { ref, type Ref } from 'vue';
import { getLogger } from '@vcsuite/logger';
import equal from 'fast-deep-equal';
import { name, version, mapVersion } from '../package.json';
import getDefaultOptions, {
  type CubeCreationOptions,
  getMergedConfig,
  getPageSizesFor,
  type Style3dOptions,
  type XplanConfig,
  type XplanTab,
  xplanWindowId,
} from './defaultOptions.js';
import { createNavbarButton } from './createNavbarButton.js';
import {
  createAddedPlansCollectionManager,
  createOverviewCollectionManager,
  zoomToFeatures,
} from './collectionManagerHelper.js';
import {
  createPlan2dLayer,
  createPlan3dLayer,
  createPlanLayer,
  featureInfoClassMap,
  getFeatureInfos,
  removeLayer,
} from './layerHelper.js';
import {
  createAddedPlanLayers,
  type AddedPlanLayers,
} from './addedPlanLayers.js';
import { getAllCubeStyles } from './cubeStyles.js';
import createContextMenu from './createContextMenu.js';
import {
  getHits,
  getPlanFeatures,
  getPlanKey,
  SUPPORTED_XPLAN_VERSIONS,
  type Plan,
  type PlanFeatureHooks,
  type PlanQuery,
  type XplanBoxService,
  type XplanBoxServicePaths,
} from './xplanAPI';
import ConfigEditor from './configEditor/ConfigEditor.vue';
import de from './i18n/de.js';
import en from './i18n/en.js';
import {
  parseState,
  writeState,
  type AddedPlanKeys,
  type ParsedXplanPluginState,
  type XplanPluginState,
} from './pluginState.js';

export type XplanPlugin = VcsPlugin<XplanConfig, XplanPluginState> & {
  readonly config: XplanConfig;
  readonly overviewCollectionManager: CollectionManager;
  readonly addedPlansCollectionManager: CollectionManager;
  readonly planLayers: VectorLayer[];
  getLayerForService(service: XplanBoxService): VectorLayer;
  readonly currentTab: Ref<XplanTab>;
  readonly projection: Projection;
  readonly cubeCreationOptions: CubeCreationOptions;
  setOverviewFilter(filter: PlanQuery): Promise<void>;
  getOverviewFilter(): PlanQuery | undefined;
  readonly overviewFilterChanged: VcsEvent<PlanQuery>;
  /**
   * Sets whether the 3D layer of an added plan should be active. If its 3D layer is not created yet, the activation
   * is applied once it is created.
   */
  setPlan3dActive(plan: Plan, active: boolean): void;
};

export type { XplanTab };

/** the result of restoring the added plans of a service from the state */
type RestoreResult = {
  restored: Plan[];
  /** the keys of the state, which matched no plan */
  missing: string[];
};

export default function xplanPlugin(customConfig: XplanConfig): XplanPlugin {
  let app: VcsUiApp | undefined;
  const config = getMergedConfig(customConfig);
  const cubeCreationOptions = structuredClone(config.cubeCreationOptions);
  let addedPlansCollectionManager: CollectionManager | undefined;
  let addedPlanLayers: AddedPlanLayers | undefined;
  let overviewCollectionManager: CollectionManager | undefined;
  const planLayers = new Map<XplanBoxService, VectorLayer>();
  let navbarButton: ReturnType<typeof createNavbarButton> | undefined;
  const currentTab = ref<XplanTab>('overview');
  let currentFilter: PlanQuery | undefined;
  const overviewFilterChanged = new VcsEvent<PlanQuery>();
  let removeContextMenu: (() => void) | undefined;
  /** aborted on destroy, to stop a still running initialize (e.g. the state restore) */
  const lifetime = new AbortController();
  /**
   * the state passed to initialize. getState returns it until initialize has created the collection managers. Its
   * addedPlans are removed per service, once restored: until then getState adds them to the live state.
   */
  let restoringState: ParsedXplanPluginState | undefined;
  const projection = new Projection(config.projection);

  function getPlanFeatureHooks(service: XplanBoxService): PlanFeatureHooks {
    return {
      onUnsupportedXplanVersion(plan): void {
        app?.notifier.add({
          message: app.vueI18n.t(
            'xplan.administration.error.unsupportedXplanVersion',
            {
              xplanVersion: plan.get('xpVersion'),
              supportedVersions: SUPPORTED_XPLAN_VERSIONS.join(', '),
            },
          ),
          type: NotificationType.ERROR,
          title: plan.get(config.bpPlanListAttribute),
        });
      },
      onErrorReadingFeatures(): void {
        app?.notifier.add({
          message: app.vueI18n.t(
            'xplan.administration.error.errorReadingFeatures',
            { service: app.vueI18n.t(`xplan.bplans.${service}`) },
          ),
          type: NotificationType.ERROR,
          title: `xplan.administration.error.errorReadingFeaturesTitle`,
        });
      },
    };
  }

  /**
   * Adds the plans with the given keys (see getPlanKey) to the added plans of the service, in the order of the keys.
   * Returns the restored plans and the keys matching no plan. Keys of plans, which getPlanFeatures already notified
   * about (e.g. an unsupported XPlan version), are not returned as missing. Depending on the planKeyAttribute, keys
   * may not be unique (e.g. the plan number): then all plans matching a key are restored.
   */
  async function restoreAddedPlans(
    service: XplanBoxService,
    keys: string[],
    activate3dLayers: boolean,
  ): Promise<RestoreResult> {
    const { signal } = lifetime;
    const collection = addedPlansCollectionManager?.get(service)?.collection;
    if (!collection || keys.length === 0) {
      return { restored: [], missing: [] };
    }
    const attribute = config.planKeyAttribute;
    const hooks = getPlanFeatureHooks(service);
    const reported = { allKeys: false, keys: new Set<string | undefined>() };
    // no count: a key may match more than one plan
    const plans = await getPlanFeatures(
      config.xplanBoxUrl,
      config.xplanBoxServicePaths,
      service,
      { keys: { attribute, values: keys } },
      projection,
      {
        onUnsupportedXplanVersion(plan): void {
          reported.keys.add(getPlanKey(plan, attribute));
          hooks.onUnsupportedXplanVersion?.(plan);
        },
        onErrorReadingFeatures(): void {
          reported.allKeys = true;
          hooks.onErrorReadingFeatures?.();
        },
      },
      signal,
    );
    if (signal.aborted) {
      return { restored: [], missing: [] };
    }
    // not Map.groupBy, which is not supported by Node 20 and older browsers
    const plansByKey = new Map<string | undefined, Plan[]>();
    plans.forEach((plan) => {
      const key = getPlanKey(plan, attribute);
      const group = plansByKey.get(key);
      if (group) {
        group.push(plan);
      } else {
        plansByKey.set(key, [plan]);
      }
    });
    const restored: Plan[] = [];
    const missing: string[] = [];
    keys.forEach((key) => {
      const matches = plansByKey.get(key);
      if (!matches) {
        getLogger(name).warning(
          `Could not restore plan ${attribute} "${key}" of service ${service}`,
        );
        if (!reported.allKeys && !reported.keys.has(key)) {
          missing.push(key);
        }
        return;
      }
      if (matches.length > 1) {
        getLogger(name).warning(
          `The ${attribute} "${key}" matches ${matches.length} plans of service ${service}, restoring all of them`,
        );
      }
      matches.forEach((plan) => {
        // null, if the plan is already added (e.g. by the user while restoring): then its layers are left untouched
        if (collection.add(plan) !== null) {
          // the 3D layer is created asynchronously, so the activation is applied once it is created
          addedPlanLayers?.setActivate3d(plan, activate3dLayers);
        }
        restored.push((collection.getByKey(plan.getId()) as Plan) ?? plan);
      });
    });
    return { restored, missing };
  }

  /**
   * Shows one notification for the plans of the state, which matched no plan, and one, if requesting them failed.
   * The keys are only listed, if they are plan numbers: the XPlanManager ids mean nothing to the user.
   */
  function notifyUnrestoredPlans(
    vcsUiApp: VcsUiApp,
    missing: string[],
    requestFailed: boolean,
  ): void {
    if (missing.length > 0) {
      vcsUiApp.notifier.add({
        message:
          config.planKeyAttribute === 'nummer'
            ? vcsUiApp.vueI18n.t('xplan.administration.error.plansNotFound', {
                keys: missing.join(', '),
              })
            : vcsUiApp.vueI18n.t(
                'xplan.administration.error.plansNotFoundCount',
                { count: missing.length },
                missing.length,
              ),
        type: NotificationType.WARNING,
      });
    }
    if (requestFailed) {
      vcsUiApp.notifier.add({
        message: 'xplan.administration.error.requestPlans',
        type: NotificationType.ERROR,
      });
    }
  }

  /**
   * Resolves once the module with the given id is loaded, including its app state (e.g. the viewpoint of a URL),
   * or once the plugin is destroyed.
   */
  function waitForModule(
    vcsUiApp: VcsUiApp,
    moduleId: string | undefined,
  ): Promise<void> {
    const { signal } = lifetime;
    if (!moduleId || signal.aborted || vcsUiApp.getModuleById(moduleId)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = (): void => {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        removeListener();
        signal.removeEventListener('abort', done);
        resolve();
      };
      const removeListener = vcsUiApp.moduleAdded.addEventListener((module) => {
        if (module._id === moduleId) {
          done();
        }
      });
      signal.addEventListener('abort', done);
    });
  }

  function removeCubeStyles(vcsUiApp: VcsUiApp): void {
    getAllCubeStyles().forEach((style) => {
      const item = vcsUiApp.styles.getByKey(style.name);
      if (item) {
        vcsUiApp.styles.remove(item);
      }
    });
  }

  return {
    get config(): XplanConfig {
      return config;
    },
    get overviewCollectionManager(): CollectionManager {
      if (overviewCollectionManager) {
        return overviewCollectionManager;
      } else {
        throw new Error(
          'overviewCollectionManager not available yet. Initialize plugin first.',
        );
      }
    },
    get addedPlansCollectionManager(): CollectionManager {
      if (addedPlansCollectionManager) {
        return addedPlansCollectionManager;
      } else {
        throw new Error(
          'addedPlansCollectionManager not available yet. Initialize plugin first.',
        );
      }
    },
    get planLayers(): VectorLayer[] {
      return [...planLayers.values()];
    },
    get projection(): Projection {
      return projection;
    },
    get currentTab(): Ref<XplanTab> {
      return currentTab;
    },
    cubeCreationOptions,
    async setOverviewFilter(query: PlanQuery): Promise<void> {
      const pageSizes = getPageSizesFor(config.xplanBoxServices);
      const promises =
        overviewCollectionManager?.componentIds.map(async (service) => {
          const pageSize = pageSizes[service as XplanBoxService];
          const collectionComponent = overviewCollectionManager?.get(service);
          if (collectionComponent) {
            const hits = await getHits(
              config.xplanBoxUrl,
              config.xplanBoxServicePaths,
              service as XplanBoxService,
              query,
            );
            if (
              overviewCollectionManager?.get(service) !== collectionComponent
            ) {
              // the plugin was destroyed in the meantime
              return Promise.resolve();
            }
            collectionComponent.setPagination({
              async getItems(
                startIndex: number,
                count: number,
              ): Promise<{ items: Plan[]; total: number }> {
                const items = await getPlanFeatures(
                  config.xplanBoxUrl,
                  config.xplanBoxServicePaths,
                  service as XplanBoxService,
                  {
                    ...query,
                    count,
                    startIndex,
                  },
                  projection,
                  getPlanFeatureHooks(service as XplanBoxService),
                );
                return {
                  items,
                  total: items.length ? hits : 0,
                };
              },
              defaultPageSize: pageSize,
            });
            return collectionComponent.pagination.value!.initialize();
          }
          return Promise.resolve();
        }) ?? [];

      await Promise.all(promises);
      currentFilter = query;
      overviewFilterChanged.raiseEvent(query);
    },
    getOverviewFilter(): PlanQuery | undefined {
      return structuredClone(currentFilter);
    },
    overviewFilterChanged,
    setPlan3dActive(plan: Plan, active: boolean): void {
      addedPlanLayers?.setActivate3d(plan, active);
    },
    get name(): string {
      return name;
    },
    get version(): string {
      return version;
    },
    get mapVersion(): string {
      return mapVersion;
    },
    async initialize(
      vcsUiApp: VcsUiApp,
      state?: XplanPluginState,
    ): Promise<void> {
      app = vcsUiApp;
      const { signal } = lifetime;
      const parsedState = parseState(state, config.xplanBoxServices);
      restoringState = parsedState;
      currentTab.value = parsedState.currentTab;

      Object.values(getFeatureInfos(config.xplanBoxVersion)).forEach(
        (featureInfo) => {
          const CTOR = featureInfoClassMap.get(featureInfo.type!);
          if (CTOR) {
            const instance = new CTOR(featureInfo);
            markVolatile(instance);
            app?.featureInfo.add(instance);
          } else {
            getLogger(name).error(
              `Constructor for ${featureInfo.type} missing`,
            );
          }
        },
      );
      await app.styles.parseItems(getAllCubeStyles(), volatileModuleId);
      if (signal.aborted) {
        // destroy already ran and could not remove the styles parsed in the meantime
        removeCubeStyles(vcsUiApp);
        return;
      }

      await Promise.all(
        config.xplanBoxServices.map(async (service) => {
          const layer = createPlanLayer(service, projection);
          planLayers.set(service, layer);
          vcsUiApp.layers.add(layer);
          await layer.activate();
        }),
      );
      if (signal.aborted) {
        return;
      }
      addedPlanLayers = createAddedPlanLayers(app, {
        create2dLayer: (plan, service) =>
          createPlan2dLayer(this, plan, service),
        create3dLayer: (plan, service, layerSignal) =>
          createPlan3dLayer(vcsUiApp, this, plan, service, layerSignal),
      });
      addedPlansCollectionManager = createAddedPlansCollectionManager(
        app,
        this,
        addedPlanLayers,
      );
      overviewCollectionManager = createOverviewCollectionManager(
        app,
        this,
        addedPlansCollectionManager,
      );
      navbarButton = createNavbarButton(app);
      removeContextMenu = createContextMenu(app, this);

      const windowOpened =
        parsedState.windowOpen &&
        navbarButton.open().catch((e: unknown) => {
          getLogger(name).error('Failed to open the xplan window', e);
        });

      const { addedPlans, all3dLayersActive } = parsedState;
      let requestFailed = false;
      const results = await Promise.all(
        config.xplanBoxServices.map((service) =>
          restoreAddedPlans(
            service,
            addedPlans[service] ?? [],
            all3dLayersActive,
          )
            .catch((e: unknown): RestoreResult => {
              if (!signal.aborted) {
                getLogger(name).error('Failed to restore added plans', e);
                requestFailed = true;
              }
              return { restored: [], missing: [] };
            })
            .finally(() => {
              delete addedPlans[service];
            }),
        ),
      );
      if (!signal.aborted) {
        notifyUnrestoredPlans(
          app,
          // a key may be missing in more than one service
          [...new Set(results.flatMap((r) => r.missing))],
          requestFailed,
        );
      }
      const restoredPlans = results.flatMap((r) => r.restored);

      if (parsedState.zoomToAddedPlans && restoredPlans.length > 0) {
        // the app applies the viewpoint of its state once the module is loaded, which would override the zoom
        await waitForModule(
          app,
          (this as { [moduleIdSymbol]?: string })[moduleIdSymbol],
        );
        if (signal.aborted) {
          return;
        }
        await zoomToFeatures(app, restoredPlans).catch((e: unknown) => {
          getLogger(name).error('Failed to zoom to the added plans', e);
        });
      }
      await windowOpened;
    },
    getState(): XplanPluginState {
      if (lifetime.signal.aborted || !app) {
        return {};
      }
      if (!addedPlansCollectionManager || !addedPlanLayers) {
        return restoringState ? writeState(restoringState) : {};
      }
      const manager = addedPlansCollectionManager;
      const pendingPlanKeys = restoringState?.addedPlans ?? {};
      const addedPlans: AddedPlanKeys = Object.fromEntries(
        config.xplanBoxServices.map((service) => {
          const plans = [...(manager.get(service)?.collection ?? [])] as Plan[];
          return [
            service,
            [
              ...new Set([
                // a plan without a key cannot be restored, so it is not written. Plans may share a key, which restores
                // all of them
                ...plans
                  .map((plan) => getPlanKey(plan, config.planKeyAttribute))
                  .filter((key) => key !== undefined),
                // the plans of the state, which are still being restored, are added once loaded
                ...(pendingPlanKeys[service] ?? []),
              ]),
            ],
          ];
        }),
      );
      return writeState({
        addedPlans,
        currentTab: currentTab.value,
        windowOpen: app.windowManager.has(xplanWindowId),
        // while restoring, the 3D activation of the state is kept, since it is applied to the plans once loaded
        all3dLayersActive:
          restoringState && Object.keys(pendingPlanKeys).length > 0
            ? restoringState.all3dLayersActive
            : addedPlanLayers.areAll3dLayersActive(),
      });
    },
    destroy(): void {
      lifetime.abort();
      Object.values(getFeatureInfos(config.xplanBoxVersion)).forEach(
        (featureInfo) => {
          const item = app?.featureInfo.getByKey(featureInfo.name);
          if (item) {
            app?.featureInfo.remove(item);
          }
        },
      );
      navbarButton?.destroy();
      removeContextMenu?.();
      // removing the layers raises layer events, which listeners (e.g. of a still mounted window) may handle using the
      // collection managers, so the layers are removed first
      addedPlanLayers?.destroy();
      addedPlanLayers = undefined;
      overviewCollectionManager?.destroy();
      overviewCollectionManager = undefined;
      addedPlansCollectionManager?.destroy();
      addedPlansCollectionManager = undefined;
      planLayers.forEach((l) => {
        if (app) {
          removeLayer(app, l);
        }
      });
      planLayers.clear();
      if (app) {
        removeCubeStyles(app);
      }
    },
    getLayerForService(service: XplanBoxService): VectorLayer {
      const layer = planLayers.get(service);
      if (!layer) {
        throw new Error(`No layer found for service ${service}`);
      }
      return layer;
    },
    getConfigEditors(): PluginConfigEditor<object>[] {
      return [
        {
          component: ConfigEditor,
          title: 'xplan.editor.title',
          infoUrlCallback: app?.getHelpUrlCallback(
            '/components/plugins/xplanToolConfig.html',
            'app-configurator',
          ),
        },
      ];
    },
    toJSON(): XplanConfig {
      const defaultOptions = getDefaultOptions();
      const mergedConfig = this.config as XplanConfig;

      const serialized: Partial<XplanConfig> = {};

      if (mergedConfig.projection.epsg !== defaultOptions.projection.epsg) {
        serialized.projection = structuredClone(mergedConfig.projection);
      }

      if (
        mergedConfig.bpPlanListAttribute !== defaultOptions.bpPlanListAttribute
      ) {
        serialized.bpPlanListAttribute = mergedConfig.bpPlanListAttribute;
      }

      if (mergedConfig.additionalStyles3d.length) {
        serialized.additionalStyles3d = [...mergedConfig.additionalStyles3d];
      }

      const serializedDefaultStyle3d: Partial<Style3dOptions> = {};
      mergedConfig.xplanBoxServices.forEach((service) => {
        if (
          mergedConfig.defaultStyle3d[service] !==
          defaultOptions.defaultStyle3d[service]
        ) {
          serializedDefaultStyle3d[service] =
            mergedConfig.defaultStyle3d[service];
        }
      });
      if (Object.keys(serializedDefaultStyle3d).length) {
        serialized.defaultStyle3d = serializedDefaultStyle3d as Style3dOptions;
      }

      if (mergedConfig.planKeyAttribute !== defaultOptions.planKeyAttribute) {
        serialized.planKeyAttribute = mergedConfig.planKeyAttribute;
      }

      if (mergedConfig.xplanBoxUrl) {
        serialized.xplanBoxUrl = mergedConfig.xplanBoxUrl;
      }

      if (mergedConfig.xplanBoxVersion !== defaultOptions.xplanBoxVersion) {
        serialized.xplanBoxVersion = mergedConfig.xplanBoxVersion;
      }

      const serializedServicePaths: Partial<XplanBoxServicePaths> = {};
      (
        Object.keys(
          defaultOptions.xplanBoxServicePaths,
        ) as (keyof XplanBoxServicePaths)[]
      ).forEach((key) => {
        if (
          mergedConfig.xplanBoxServicePaths[key] !==
          defaultOptions.xplanBoxServicePaths[key]
        ) {
          serializedServicePaths[key] = mergedConfig.xplanBoxServicePaths[key];
        }
      });
      if (Object.keys(serializedServicePaths).length) {
        serialized.xplanBoxServicePaths =
          serializedServicePaths as XplanBoxServicePaths;
      }

      if (
        !equal(mergedConfig.xplanBoxServices, defaultOptions.xplanBoxServices)
      ) {
        serialized.xplanBoxServices = [...mergedConfig.xplanBoxServices];
      }

      if (
        mergedConfig.filterInitiallyOpen !== defaultOptions.filterInitiallyOpen
      ) {
        serialized.filterInitiallyOpen = mergedConfig.filterInitiallyOpen;
      }

      if (
        !equal(
          mergedConfig.vegetationCreationOptions,
          defaultOptions.vegetationCreationOptions,
        )
      ) {
        serialized.vegetationCreationOptions = structuredClone(
          mergedConfig.vegetationCreationOptions,
        );
      }

      const serializedCubeOptions: Partial<CubeCreationOptions> = {};
      if (
        !equal(
          mergedConfig.cubeCreationOptions.bezugspunktPriority,
          defaultOptions.cubeCreationOptions.bezugspunktPriority,
        )
      ) {
        serializedCubeOptions.bezugspunktPriority = [
          ...mergedConfig.cubeCreationOptions.bezugspunktPriority,
        ];
      }

      if (
        !equal(
          mergedConfig.cubeCreationOptions.heightAttributePriority,
          defaultOptions.cubeCreationOptions.heightAttributePriority,
        )
      ) {
        serializedCubeOptions.heightAttributePriority = [
          ...mergedConfig.cubeCreationOptions.heightAttributePriority,
        ];
      }

      if (
        !equal(
          mergedConfig.cubeCreationOptions.storeyAttributePriority,
          defaultOptions.cubeCreationOptions.storeyAttributePriority,
        )
      ) {
        serializedCubeOptions.storeyAttributePriority = [
          ...mergedConfig.cubeCreationOptions.storeyAttributePriority,
        ];
      }

      if (
        mergedConfig.cubeCreationOptions.defaultStoreyHeight !==
        defaultOptions.cubeCreationOptions.defaultStoreyHeight
      ) {
        serializedCubeOptions.defaultStoreyHeight =
          mergedConfig.cubeCreationOptions.defaultStoreyHeight;
      }

      if (
        mergedConfig.cubeCreationOptions.terrainLevelMethod !==
        defaultOptions.cubeCreationOptions.terrainLevelMethod
      ) {
        serializedCubeOptions.terrainLevelMethod =
          mergedConfig.cubeCreationOptions.terrainLevelMethod;
      }

      if (Object.keys(serializedCubeOptions).length) {
        serialized.cubeCreationOptions =
          serializedCubeOptions as CubeCreationOptions;
      }

      if (mergedConfig.minZIndex !== defaultOptions.minZIndex) {
        serialized.minZIndex = mergedConfig.minZIndex;
      }

      return serialized as XplanConfig;
    },
    i18n: {
      en,
      de,
    },
  };
}
