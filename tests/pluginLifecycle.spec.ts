import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ClippingPolygonObject,
  vcsLayerName,
  type InteractionEvent,
} from '@vcmap/core';
import { NotificationType, VcsUiApp, type VcsAction } from '@vcmap/ui';
import Feature from 'ol/Feature.js';
import { Polygon } from 'ol/geom.js';
import xplanPlugin, { type XplanPlugin } from '../src/index.js';
import { markPlanClippingPolygon } from '../src/collectionManagerHelper.js';
import type { XplanPluginState } from '../src/pluginState.js';
import type { XplanConfig } from '../src/defaultOptions.js';
import {
  getPlanFeatures,
  xplanFeatureTypeSymbol,
  type Plan,
} from '../src/xplanAPI.js';

vi.mock('../src/xplanAPI.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPlanFeatures: vi.fn(),
}));

/**
 * Creates a plan with the given key (xplanMgrPlanId), which is also used as its id, unless another id is given.
 * If the key is undefined, the plan has no key.
 */
function createPlan(
  key: string | undefined,
  id = key ?? 'noKey',
  properties: Record<string, unknown> = {},
): Plan {
  const plan = new Feature({
    name: `Plan ${key}`,
    xplanMgrPlanId: key,
    ...properties,
    geometry: new Polygon([
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ]),
  }) as unknown as Plan;
  plan.setId(id);
  (plan as unknown as Record<symbol, unknown>)[xplanFeatureTypeSymbol] = {
    wmsUrl: 'http://localhost/wms',
  };
  return plan;
}

describe('plugin lifecycle', () => {
  let app: VcsUiApp;
  let plugin: XplanPlugin;
  let resolvePlans: (plans: Plan[]) => void;

  /** adds the plugin to the app and returns the promise of its initialize call */
  function addPlugin(state: XplanPluginState): Promise<void> {
    let initialized: Promise<void> = Promise.resolve();
    const initialize = plugin.initialize!.bind(plugin);
    plugin.initialize = (vcsUiApp): Promise<void> => {
      initialized = initialize(vcsUiApp, state) as Promise<void>;
      return initialized;
    };
    app.plugins.add(plugin);
    return initialized;
  }

  function hasPlanLayers(): boolean {
    return [...app.layers].some((l) => /_[23]d$/.test(l.name));
  }

  beforeEach(() => {
    // the request is not aborted, to simulate a response arriving after destroy
    vi.mocked(getPlanFeatures).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlans = resolve;
        }),
    );
    app = new VcsUiApp();
    plugin = xplanPlugin({
      xplanBoxUrl: 'http://localhost/xplan/',
      xplanBoxServices: ['current'],
    });
  });

  afterEach(() => {
    app.destroy();
    vi.mocked(getPlanFeatures).mockReset();
  });

  function getAddedPlanIds(): unknown[] {
    return [
      ...plugin.addedPlansCollectionManager.get('current')!.collection,
    ].map((plan) => (plan as Plan).getId());
  }

  it('should restore the added plans of the state', async () => {
    const initialized = addPlugin({ p: { current: ['plan'] } });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    resolvePlans([createPlan('plan')]);
    await initialized;
    expect(app.layers.hasKey('plan_2d')).to.be.true;
    expect(plugin.getState!()).to.deep.equal({ p: { current: ['plan'] } });
    plugin.destroy!();
    expect(hasPlanLayers()).to.be.false;
  });

  it('should not write the plans of the state to the state, if restoring them failed, and notify about it', async () => {
    const notify = vi.spyOn(app.notifier, 'add');
    vi.mocked(getPlanFeatures).mockRejectedValue(new Error('network error'));
    await addPlugin({ p: { current: ['1', '2'] } });
    expect(getAddedPlanIds()).to.be.empty;
    expect(plugin.getState!()).to.deep.equal({});
    expect(notify).toHaveBeenCalledOnce();
    expect(notify.mock.calls[0][0]).to.include({
      type: NotificationType.ERROR,
      message: 'xplan.administration.error.requestPlans',
    });
  });

  it('should notify once with the count of the plans of the state, which were not found', async () => {
    plugin = xplanPlugin({
      xplanBoxUrl: 'http://localhost/xplan/',
      xplanBoxServices: ['current', 'archive'],
    });
    const notify = vi.spyOn(app.notifier, 'add');
    vi.mocked(getPlanFeatures).mockImplementation((_url, _paths, service) =>
      Promise.resolve(service === 'current' ? [createPlan('1')] : []),
    );
    await addPlugin({ p: { current: ['1', '4711'], archive: ['4712'] } });
    expect(getAddedPlanIds()).to.deep.equal(['1']);
    expect(notify).toHaveBeenCalledOnce();
    const { type, message } = notify.mock.calls[0][0];
    expect(type).to.equal(NotificationType.WARNING);
    // the XPlanManager ids mean nothing to the user, so they are not listed
    expect(message).to.equal(
      app.vueI18n.t(
        'xplan.administration.error.plansNotFoundCount',
        { count: 2 },
        2,
      ),
    );
    expect(message).not.to.include('4711');
  });

  it('should list the plan numbers of the state, which were not found, once', async () => {
    const config: Partial<XplanConfig> = {
      xplanBoxUrl: 'http://localhost/xplan/',
      xplanBoxServices: ['current', 'archive'],
      planKeyAttribute: 'nummer',
    };
    plugin = xplanPlugin(config as XplanConfig);
    const notify = vi.spyOn(app.notifier, 'add');
    vi.mocked(getPlanFeatures).mockImplementation((_url, _paths, service) =>
      Promise.resolve(
        service === 'current'
          ? [createPlan('1', '1', { nummer: '3-068' })]
          : [],
      ),
    );
    await addPlugin({ p: { current: ['3-068', '12', '7'], archive: ['12'] } });
    expect(notify).toHaveBeenCalledOnce();
    expect(notify.mock.calls[0][0].message).to.equal(
      app.vueI18n.t('xplan.administration.error.plansNotFound', {
        keys: '12, 7',
      }),
    );
  });

  it('should not notify about plans, if all were restored', async () => {
    const notify = vi.spyOn(app.notifier, 'add');
    vi.mocked(getPlanFeatures).mockResolvedValue([createPlan('1')]);
    await addPlugin({ p: { current: ['1'] } });
    expect(notify).not.toHaveBeenCalled();
  });

  it('should not report the keys of plans with an unsupported XPlan version as not found', async () => {
    const notify = vi.spyOn(app.notifier, 'add');
    vi.mocked(getPlanFeatures).mockImplementation(
      (_url, _paths, _service, _query, _projection, hooks) => {
        hooks?.onUnsupportedXplanVersion?.(createPlan('old'));
        return Promise.resolve([createPlan('1')]);
      },
    );
    await addPlugin({ p: { current: ['1', 'old', 'gone'] } });
    const notifications = notify.mock.calls.map(([n]) => n);
    expect(notifications.map((n) => n.type)).to.deep.equal([
      NotificationType.ERROR,
      NotificationType.WARNING,
    ]);
    // only "gone" is counted
    expect(notifications[1].message).to.equal(
      app.vueI18n.t(
        'xplan.administration.error.plansNotFoundCount',
        { count: 1 },
        1,
      ),
    );
  });

  it('should not report the plans as not found, if reading the features of the service failed', async () => {
    const notify = vi.spyOn(app.notifier, 'add');
    vi.mocked(getPlanFeatures).mockImplementation(
      (_url, _paths, _service, _query, _projection, hooks) => {
        hooks?.onErrorReadingFeatures?.();
        return Promise.resolve([]);
      },
    );
    await addPlugin({ p: { current: ['1', '2'] } });
    expect(notify).toHaveBeenCalledOnce();
    expect(notify.mock.calls[0][0].type).to.equal(NotificationType.ERROR);
    expect(notify.mock.calls[0][0].title).to.equal(
      'xplan.administration.error.errorReadingFeaturesTitle',
    );
  });

  it('should restore the plans of the state by their keys, in the order of the state', async () => {
    const initialized = addPlugin({ p: { current: ['2', 'missing', '1'] } });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    expect(vi.mocked(getPlanFeatures).mock.calls[0][3]).to.deep.equal({
      keys: { attribute: 'xplanMgrPlanId', values: ['2', 'missing', '1'] },
    });
    resolvePlans([createPlan('1'), createPlan('2')]);
    await initialized;
    expect(getAddedPlanIds()).to.deep.equal(['2', '1']);
    expect(plugin.getState!()).to.deep.equal({ p: { current: ['2', '1'] } });
  });

  it('should restore all plans matching a key of the configured planKeyAttribute', async () => {
    const config: Partial<XplanConfig> = {
      xplanBoxUrl: 'http://localhost/xplan/',
      xplanBoxServices: ['current'],
      planKeyAttribute: 'nummer',
    };
    plugin = xplanPlugin(config as XplanConfig);
    const initialized = addPlugin({ p: { current: ['3-068', '2-029c'] } });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    expect(vi.mocked(getPlanFeatures).mock.calls[0][3]).to.deep.equal({
      keys: { attribute: 'nummer', values: ['3-068', '2-029c'] },
    });
    resolvePlans([
      createPlan('1', '1', { nummer: '3-068' }),
      createPlan('2', '2', { nummer: '2-029c' }),
      createPlan('3', '3', { nummer: '3-068' }),
    ]);
    await initialized;
    expect(getAddedPlanIds()).to.deep.equal(['1', '3', '2']);
    expect(plugin.getState!()).to.deep.equal({
      p: { current: ['3-068', '2-029c'] },
    });
  });

  it('should not write added plans without a key to the state', async () => {
    const initialized = addPlugin({});
    await initialized;
    const { collection } = plugin.addedPlansCollectionManager.get('current')!;
    collection.add(createPlan(undefined));
    collection.add(createPlan('1'));
    expect(plugin.getState!().p).to.deep.equal({ current: ['1'] });
  });

  it('should return the parsed initial state, before the plugin is set up', async () => {
    let state: XplanPluginState | undefined;
    vi.spyOn(app.styles, 'parseItems').mockImplementation(() => {
      state = plugin.getState!();
      return Promise.resolve();
    });
    const initialized = addPlugin({
      p: { current: ['plan', ''], archive: ['other'] },
      t: 'added',
      c: true,
      z: true,
    });
    expect(state).to.deep.equal({
      p: { current: ['plan'] },
      t: 'added',
      c: true,
    });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    resolvePlans([]);
    await initialized;
  });

  it('should return the live state with the plans still being restored', async () => {
    const initialized = addPlugin({
      p: { current: ['plan', ''], archive: ['other'] },
      t: 'added',
      z: true,
    });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    expect(plugin.getState!()).to.deep.equal({
      p: { current: ['plan'] },
      t: 'added',
    });
    plugin.addedPlansCollectionManager
      .get('current')!
      .collection.add(createPlan('user'));
    plugin.currentTab.value = 'overview';
    expect(plugin.getState!()).to.deep.equal({
      p: { current: ['user', 'plan'] },
    });
    resolvePlans([createPlan('plan')]);
    await initialized;
    expect(plugin.getState!()).to.deep.equal({
      p: { current: ['user', 'plan'] },
    });
  });

  it('should write the 3D activation of the state, while restoring the plans', async () => {
    const initialized = addPlugin({ p: { current: ['plan'] }, c: true });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    expect(plugin.getState!().c).to.be.true;
    resolvePlans([createPlan('plan')]);
    await initialized;
    expect(plugin.getState!().c).to.be.true;
  });

  it('should keep the 3D activation of a plan added while restoring', async () => {
    const initialized = addPlugin({ p: { current: ['plan'] } });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    const userPlan = createPlan('plan');
    plugin.addedPlansCollectionManager.get('current')!.collection.add(userPlan);
    plugin.setPlan3dActive(userPlan, true);
    resolvePlans([createPlan('plan')]);
    await initialized;
    expect(getAddedPlanIds()).to.deep.equal(['plan']);
    expect(plugin.getState!().c).to.be.true;
  });

  it('should provide a remove entry in the context menu of a restored plan layer', async () => {
    const addEventHandler = vi.spyOn(app.contextMenuManager, 'addEventHandler');
    const initialized = addPlugin({ p: { current: ['plan'] } });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    resolvePlans([createPlan('plan', 'id1')]);
    await initialized;
    const handler = addEventHandler.mock.calls[0][0] as (
      event: InteractionEvent,
    ) => VcsAction[];

    const feature = new Feature();
    (feature as unknown as Record<symbol, unknown>)[vcsLayerName] = 'id1_2d';
    const entries = handler({
      position: [0, 0, 0],
      feature,
    } as unknown as InteractionEvent);
    expect(entries.map((e) => e.name)).to.deep.equal([
      'xplan.bplans.removePlan',
    ]);
    await entries[0].callback();
    expect(getAddedPlanIds()).to.be.empty;
  });

  it('should remove the clipping polygons of the added plans on destroy', async () => {
    const initialized = addPlugin({ p: { current: ['plan'] } });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    resolvePlans([createPlan('plan')]);
    await initialized;
    const coordinates = [
      [0, 0],
      [1, 0],
      [1, 1],
    ];
    // as added by the hide existing buildings action
    const planClippingPolygon = new ClippingPolygonObject({
      name: 'plan',
      coordinates,
    });
    markPlanClippingPolygon(planClippingPolygon, createPlan('plan'));
    // named like a polygon of the plan, but of another plan
    const otherClippingPolygon = new ClippingPolygonObject({
      name: 'plan_0',
      coordinates,
    });
    markPlanClippingPolygon(otherClippingPolygon, createPlan('plan_0'));
    app.clippingPolygons.add(planClippingPolygon);
    app.clippingPolygons.add(otherClippingPolygon);
    plugin.destroy!();
    expect([...app.clippingPolygons]).to.deep.equal([otherClippingPolygon]);
  });

  it('should not add the restored plans, if destroyed while loading them', async () => {
    const initialized = addPlugin({ p: { current: ['plan'] }, z: true });
    await vi.waitFor(() => {
      expect(getPlanFeatures).toHaveBeenCalledOnce();
    });
    const signal = vi.mocked(getPlanFeatures).mock.calls[0][6];
    plugin.destroy!();
    expect(signal?.aborted).to.be.true;
    resolvePlans([createPlan('plan')]);
    await initialized;
    expect(hasPlanLayers()).to.be.false;
    expect(plugin.getState!()).to.deep.equal({});
  });
});
