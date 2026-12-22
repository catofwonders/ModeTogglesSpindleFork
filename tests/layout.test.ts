import { describe, expect, test } from 'bun:test';
import { labelledRules } from '../src/layout';

const m = (name: string, description: string) => ({ name, description });

describe('labelledRules', () => {
  test('names the family and puts the level before its 0', () => {
    expect(labelledRules([m('Reach 0: How Reach Works', 'Reach is fixed.'), m('Reach 1: Slight', 'Only a little.')]))
      .toEqual(['## Reach: Slight\nOnly a little.\nHow this works: Reach is fixed.']);
  });
  test('labels each level when several are on', () => {
    expect(labelledRules([m('Who 0: Only These', 'Nobody else.'), m('Who 2: Enemies', 'Foes.'), m('Who 10: Women', 'Women.')]))
      .toEqual(['## Who: Enemies; Women\nEnemies: Foes.\nWomen: Women.\nHow this works: Nobody else.']);
  });
  test('a 0 alone, levels alone, and modes without a family', () => {
    expect(labelledRules([m('Size 0: How', 'A.'), m('Fate 3: Eaten', 'B.'), m('Fog', 'C.'), m('Rain', 'D.')]))
      .toEqual(['## Size\nA.', '## Fate: Eaten\nB.', '## Fog\nC.', '## Rain\nD.']);
  });
});
