import { describe, it, expect } from 'vitest';
import Feature from 'ol/Feature.js';
import { getMergedConfig, type XplanConfig } from '../src/defaultOptions.js';
import { getPlanKey, type Plan } from '../src/xplanAPI.js';
import plugin from '../src/index.js';

/**
 * Partial configs are valid plugin input, missing keys are filled with defaults.
 */
function partialConfig(config: object): XplanConfig {
  return config as XplanConfig;
}

describe('planKeyAttribute', () => {
  describe('getMergedConfig', () => {
    it('should default to xplanMgrPlanId', () => {
      expect(getMergedConfig(partialConfig({})).planKeyAttribute).to.equal(
        'xplanMgrPlanId',
      );
    });

    it('should use a configured attribute', () => {
      expect(
        getMergedConfig(partialConfig({ planKeyAttribute: 'nummer' }))
          .planKeyAttribute,
      ).to.equal('nummer');
    });

    it('should fall back to the default for invalid attributes', () => {
      expect(
        getMergedConfig(partialConfig({ planKeyAttribute: 'name' }))
          .planKeyAttribute,
      ).to.equal('xplanMgrPlanId');
    });
  });

  describe('toJSON', () => {
    it('should not serialize the default attribute', () => {
      const instance = plugin(partialConfig({}));
      expect(instance.toJSON!()).not.to.have.property('planKeyAttribute');
      instance.destroy?.();
    });

    it('should serialize a configured attribute', () => {
      const instance = plugin(partialConfig({ planKeyAttribute: 'nummer' }));
      expect(instance.toJSON!().planKeyAttribute).to.equal('nummer');
      instance.destroy?.();
    });
  });

  describe('getPlanKey', () => {
    function createPlan(properties: Record<string, unknown>): Plan {
      return new Feature(properties) as unknown as Plan;
    }

    it('should return the value of the attribute as a trimmed string', () => {
      const plan = createPlan({ xplanMgrPlanId: '980', nummer: ' 3-068 ' });
      expect(getPlanKey(plan, 'xplanMgrPlanId')).to.equal('980');
      expect(getPlanKey(plan, 'nummer')).to.equal('3-068');
    });

    it('should return numbers as strings', () => {
      expect(
        getPlanKey(createPlan({ xplanMgrPlanId: 980 }), 'xplanMgrPlanId'),
      ).to.equal('980');
    });

    it('should return undefined for missing or empty values', () => {
      expect(getPlanKey(createPlan({}), 'nummer')).to.be.undefined;
      expect(getPlanKey(createPlan({ nummer: ' ' }), 'nummer')).to.be.undefined;
    });
  });
});
