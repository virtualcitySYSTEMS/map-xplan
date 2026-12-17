import { CesiumMap, type Layer } from '@vcmap/core';
import type { VcsUiApp } from '@vcmap/ui';
import { getLogger } from '@vcsuite/logger';
import { name } from '../package.json';
import type { Plan, XplanBoxService } from './xplanAPI.js';
import { removeLayer } from './layerHelper.js';

/**
 * Creates the layers of an added plan. The created layers must not be added to the app yet, this is
 * done by the AddedPlanLayers, which owns them.
 */
export type PlanLayerFactories = {
  create2dLayer: (plan: Plan, service: XplanBoxService) => Layer;
  /**
   * Resolves with undefined, if the plan has no 3D features. Should reject (or resolve) early, once the signal is aborted.
   */
  create3dLayer: (
    plan: Plan,
    service: XplanBoxService,
    signal: AbortSignal,
  ) => Promise<Layer | undefined>;
};

/**
 * - deferred: waiting for a CesiumMap to be activated (also after a failed creation, to retry it)
 * - loading: the 3D features are being loaded
 * - ready: the 3D layer is created and added to the app
 * - none: the plan has no 3D features
 */
type Plan3dState = 'deferred' | 'loading' | 'ready' | 'none';

type PlanLayerEntry = {
  readonly service: XplanBoxService;
  /** aborted, once the plan is removed */
  readonly abortController: AbortController;
  readonly layer2d: Layer;
  state3d: Plan3dState;
  layer3d?: Layer;
  /** the desired 3D layer state, applied once the 3D layer is created */
  activate3d: boolean;
};

/**
 * Owns the 2D and 3D layers of the added plans, including the asynchronous (and deferred) 3D layer creation.
 */
export type AddedPlanLayers = {
  /**
   * Creates the 2D layer of the plan and starts creating its 3D layer. The 3D layer creation is deferred
   * until a CesiumMap is active.
   */
  add(plan: Plan, service: XplanBoxService): void;
  /**
   * Removes all layers of the plan and cancels a pending 3D layer creation.
   */
  remove(plan: Plan): void;
  /**
   * Sets whether the 3D layer of the plan should be active. If the 3D layer is not created yet, it is applied once
   * the layer is created.
   */
  setActivate3d(plan: Plan, activate: boolean): void;
  /**
   * True, if there is at least one added plan with a 3D layer (or one which may still get a 3D layer) and all of them
   * are (or will be) active.
   */
  areAll3dLayersActive(): boolean;
  /**
   * Removes all layers and cancels all pending 3D layer creations.
   */
  destroy(): void;
};

function activateLayer(layer: Layer): void {
  layer.activate().catch((e: unknown) => {
    getLogger(name).error(`Failed to activate layer ${layer.name}`, e);
  });
}

export function createAddedPlanLayers(
  app: VcsUiApp,
  factories: PlanLayerFactories,
): AddedPlanLayers {
  const entries = new Map<Plan, PlanLayerEntry>();

  async function create3dLayer(
    plan: Plan,
    entry: PlanLayerEntry,
  ): Promise<void> {
    entry.state3d = 'loading';
    const { signal } = entry.abortController;
    let layer: Layer | undefined;
    try {
      layer = await factories.create3dLayer(plan, entry.service, signal);
    } catch (e) {
      if (!signal.aborted) {
        // e.g. the globe was not set up yet: retried on the next CesiumMap activation
        entry.state3d = 'deferred';
        getLogger(name).error(
          `Failed to create the 3D layer of plan ${String(plan.getId())}`,
          e,
        );
      }
      return;
    }
    if (signal.aborted) {
      // the plan was removed in the meantime
      layer?.destroy();
      return;
    }
    if (!layer) {
      entry.state3d = 'none';
      return;
    }
    entry.layer3d = layer;
    entry.state3d = 'ready';
    app.layers.add(layer);
    if (entry.activate3d) {
      activateLayer(layer);
    }
  }

  function remove(plan: Plan): void {
    const entry = entries.get(plan);
    if (!entry) {
      return;
    }
    entries.delete(plan);
    entry.abortController.abort();
    removeLayer(app, entry.layer2d);
    if (entry.layer3d) {
      removeLayer(app, entry.layer3d);
    }
  }

  /**
   * Whether the 3D layers can be created. The active map is set before it is activated: while a CesiumMap is still
   * activating (e.g. on startup), its globe does not have the terrain provider of the terrain layer yet, which the
   * 3D layer creation samples. So the 3D layer creation waits for the mapActivated event of a CesiumMap.
   */
  let cesiumReady =
    app.maps.activeMap instanceof CesiumMap && app.maps.activeMap.active;

  const mapActivatedListener = app.maps.mapActivated.addEventListener((map) => {
    cesiumReady = map instanceof CesiumMap;
    if (cesiumReady) {
      entries.forEach((entry, plan) => {
        if (entry.state3d === 'deferred') {
          // eslint-disable-next-line no-void
          void create3dLayer(plan, entry);
        }
      });
    }
  });

  return {
    add(plan, service): void {
      if (entries.has(plan)) {
        return;
      }
      const layer2d = factories.create2dLayer(plan, service);
      const entry: PlanLayerEntry = {
        service,
        abortController: new AbortController(),
        layer2d,
        state3d: 'deferred',
        activate3d: false,
      };
      entries.set(plan, entry);
      app.layers.add(layer2d);
      activateLayer(layer2d);
      if (cesiumReady) {
        // eslint-disable-next-line no-void
        void create3dLayer(plan, entry);
      }
    },
    remove,
    setActivate3d(plan, activate): void {
      const entry = entries.get(plan);
      if (!entry) {
        return;
      }
      entry.activate3d = activate;
      if (entry.layer3d) {
        if (activate) {
          activateLayer(entry.layer3d);
        } else {
          entry.layer3d.deactivate();
        }
      }
    },
    areAll3dLayersActive(): boolean {
      const states = [...entries.values()]
        .filter(({ state3d }) => state3d !== 'none')
        .map(({ layer3d, activate3d }) =>
          layer3d ? layer3d.active || layer3d.loading : activate3d,
        );
      return states.length > 0 && states.every((active) => active);
    },
    destroy(): void {
      mapActivatedListener();
      [...entries.keys()].forEach(remove);
    },
  };
}
