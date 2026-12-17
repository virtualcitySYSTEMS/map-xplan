import { is, ofLiteralType } from '@vcsuite/check';
import { XPLAN_TABS, type XplanTab } from './defaultOptions.js';
import { toPlanKey, type XplanBoxService } from './xplanAPI.js';

/**
 * The keys of the added plans per service, see getPlanKey and the planKeyAttribute config. Keys are opaque strings, so
 * other backends can provide their own.
 */
export type AddedPlanKeys = Partial<Record<XplanBoxService, string[]>>;

/**
 * The serialized plugin state. Short keys are used, since the state is also written to the URL.
 */
export type XplanPluginState = {
  p?: AddedPlanKeys;
  /**
   * the current tab
   * @default 'overview'
   */
  t?: XplanTab;
  /**
   * whether the window should be initially open
   * @default false
   */
  w?: boolean;
  /**
   * whether the 3D layers (cubes) of all added plans, which support them, should be activated.
   * Only written if all available 3D layers are active.
   * @default false
   */
  c?: boolean;
  /**
   * whether to zoom to the extent of the initially added plans. Only read, never written.
   * @default false
   */
  z?: boolean;
};

export type XplanPluginStateValues = {
  addedPlans: AddedPlanKeys;
  currentTab: XplanTab;
  windowOpen: boolean;
  all3dLayersActive: boolean;
};

export type ParsedXplanPluginState = XplanPluginStateValues & {
  zoomToAddedPlans: boolean;
};

const defaultStateTab: XplanTab = 'overview';

export function writeState({
  addedPlans,
  currentTab,
  windowOpen,
  all3dLayersActive,
}: XplanPluginStateValues): XplanPluginState {
  const state: XplanPluginState = {};
  const nonEmpty = Object.entries(addedPlans).filter(
    ([, keys]) => keys?.length,
  );
  if (nonEmpty.length > 0) {
    state.p = Object.fromEntries(nonEmpty);
  }
  if (currentTab !== defaultStateTab) {
    state.t = currentTab;
  }
  if (windowOpen) {
    state.w = true;
  }
  if (all3dLayersActive) {
    state.c = true;
  }
  return state;
}

export function parseState(
  state: unknown,
  services: XplanBoxService[],
): ParsedXplanPluginState {
  const { p, t, w, c, z } = (
    state && typeof state === 'object' ? state : {}
  ) as Record<string, unknown>;
  const addedPlans: AddedPlanKeys = {};
  if (p && typeof p === 'object') {
    services.forEach((service) => {
      const keys = (p as Record<string, unknown>)[service];
      if (Array.isArray(keys)) {
        const validKeys = [
          ...new Set(keys.map(toPlanKey).filter((k) => k !== undefined)),
        ];
        if (validKeys.length > 0) {
          addedPlans[service] = validKeys;
        }
      }
    });
  }
  return {
    addedPlans,
    currentTab: is(t, ofLiteralType(XPLAN_TABS)) ? t : defaultStateTab,
    windowOpen: w === true,
    all3dLayersActive: c === true,
    zoomToAddedPlans: z === true,
  };
}
