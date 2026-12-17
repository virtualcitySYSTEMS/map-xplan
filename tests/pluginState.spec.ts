import { describe, it, expect } from 'vitest';
import {
  parseState,
  writeState,
  type XplanPluginStateValues,
} from '../src/pluginState.js';
import type { XplanBoxService } from '../src/xplanAPI.js';

const services: XplanBoxService[] = ['current', 'pre', 'archive'];

function getValues(
  values: Partial<XplanPluginStateValues> = {},
): XplanPluginStateValues {
  return {
    addedPlans: {},
    currentTab: 'overview',
    windowOpen: false,
    all3dLayersActive: false,
    ...values,
  };
}

describe('pluginState', () => {
  describe('writeState', () => {
    it('should return an empty object for the default state', () => {
      expect(writeState(getValues())).to.deep.equal({});
      expect(
        writeState(getValues({ addedPlans: { current: [] } })),
      ).to.deep.equal({});
    });

    it('should write all non default values', () => {
      const state = writeState({
        addedPlans: { current: ['a', 'b'], pre: [], archive: ['c'] },
        currentTab: 'added',
        windowOpen: true,
        all3dLayersActive: true,
      });
      expect(state).to.deep.equal({
        p: { current: ['a', 'b'], archive: ['c'] },
        t: 'added',
        w: true,
        c: true,
      });
    });

    it('should never write the zoom flag', () => {
      const state = writeState(
        getValues({ addedPlans: { current: ['a'] }, windowOpen: true }),
      );
      expect(state).to.not.have.property('z');
    });
  });

  describe('parseState', () => {
    it('should round trip a written state', () => {
      const values: XplanPluginStateValues = {
        addedPlans: { current: ['a', 'b'], archive: ['c'] },
        currentTab: 'added',
        windowOpen: true,
        all3dLayersActive: true,
      };
      expect(parseState(writeState(values), services)).to.deep.equal({
        ...values,
        zoomToAddedPlans: false,
      });
    });

    it('should round trip the default tab', () => {
      const parsed = parseState(
        writeState(getValues({ addedPlans: { current: ['a'] } })),
        services,
      );
      expect(parsed.currentTab).to.equal('overview');
    });

    it('should return the defaults, if no state is given', () => {
      [undefined, null, 'foo', 1, []].forEach((state) => {
        expect(parseState(state, services)).to.deep.equal({
          addedPlans: {},
          currentTab: 'overview',
          windowOpen: false,
          all3dLayersActive: false,
          zoomToAddedPlans: false,
        });
      });
    });

    it('should read the zoom flag', () => {
      expect(parseState({ z: true }, services).zoomToAddedPlans).to.be.true;
    });

    it('should ignore services which are not configured', () => {
      const parsed = parseState(
        { p: { current: ['a'], pre: ['b'], foo: ['c'] } },
        ['current'],
      );
      expect(parsed.addedPlans).to.deep.equal({ current: ['a'] });
    });

    it('should fall back to defaults for invalid values', () => {
      const parsed = parseState(
        { p: 'a', t: 'foo', w: 'true', c: 1, z: 'yes' },
        services,
      );
      expect(parsed).to.deep.equal({
        addedPlans: {},
        currentTab: 'overview',
        windowOpen: false,
        all3dLayersActive: false,
        zoomToAddedPlans: false,
      });
    });

    it('should drop invalid and duplicate plan keys', () => {
      const parsed = parseState(
        { p: { current: ['a', '', null, true, NaN, 'a', 'b'], pre: 'x' } },
        services,
      );
      expect(parsed.addedPlans).to.deep.equal({ current: ['a', 'b'] });
    });

    it('should trim plan keys', () => {
      const parsed = parseState(
        { p: { current: [' 3-068 ', '  '] } },
        services,
      );
      expect(parsed.addedPlans).to.deep.equal({ current: ['3-068'] });
    });

    it('should read numeric plan keys as strings', () => {
      const parsed = parseState({ p: { current: [980, '980', 12] } }, services);
      expect(parsed.addedPlans).to.deep.equal({ current: ['980', '12'] });
    });
  });
});
