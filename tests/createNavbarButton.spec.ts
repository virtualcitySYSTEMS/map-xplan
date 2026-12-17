import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { VcsUiApp } from '@vcmap/ui';
import { ref } from 'vue';
import { name } from '../package.json';
import { createNavbarButton } from '../src/createNavbarButton.js';
import {
  bplanFilterWindowId,
  getMergedConfig,
  xplanWindowId,
} from '../src/defaultOptions.js';
import type { PlanQuery } from '../src/xplanAPI.js';

describe('createNavbarButton', () => {
  let app: VcsUiApp;
  let navbarButton: ReturnType<typeof createNavbarButton>;
  let resolveFilter: () => void;
  let setOverviewFilter: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    app = new VcsUiApp();
    let filter: PlanQuery | undefined;
    setOverviewFilter = vi.fn(
      (query: PlanQuery) =>
        new Promise<void>((resolve) => {
          resolveFilter = (): void => {
            filter = query;
            resolve();
          };
        }),
    );
    app.plugins.add({
      name,
      config: getMergedConfig({}),
      currentTab: ref('overview'),
      getOverviewFilter: () => filter,
      setOverviewFilter,
    } as unknown as Parameters<typeof app.plugins.add>[0]);
    navbarButton = createNavbarButton(app);
  });

  afterEach(() => {
    navbarButton.destroy();
    app.destroy();
  });

  it('should load the overview and open the window on first open', async () => {
    const opened = navbarButton.open();
    expect(app.windowManager.has(xplanWindowId)).to.be.false;
    resolveFilter();
    await opened;
    expect(setOverviewFilter).toHaveBeenCalledOnce();
    expect(app.windowManager.has(xplanWindowId)).to.be.true;
    expect(app.windowManager.has(bplanFilterWindowId)).to.be.true;
  });

  it('should not open the filter window on first open, if filterInitiallyOpen is false', async () => {
    navbarButton.destroy();
    const plugin = app.plugins.getByKey(name) as unknown as {
      config: ReturnType<typeof getMergedConfig>;
    };
    plugin.config = getMergedConfig({ filterInitiallyOpen: false });
    navbarButton = createNavbarButton(app);
    const opened = navbarButton.open();
    resolveFilter();
    await opened;
    expect(app.windowManager.has(xplanWindowId)).to.be.true;
    expect(app.windowManager.has(bplanFilterWindowId)).to.be.false;
  });

  it('should share a running open with concurrent opens', async () => {
    const first = navbarButton.open();
    const second = navbarButton.open();
    expect(second).to.equal(first);
    resolveFilter();
    await Promise.all([first, second]);
    expect(setOverviewFilter).toHaveBeenCalledOnce();
    expect(app.windowManager.has(xplanWindowId)).to.be.true;
  });

  it('should not open the window, if destroyed while loading the overview', async () => {
    const opened = navbarButton.open();
    navbarButton.destroy();
    resolveFilter();
    await opened;
    expect(app.windowManager.has(xplanWindowId)).to.be.false;
  });
});
