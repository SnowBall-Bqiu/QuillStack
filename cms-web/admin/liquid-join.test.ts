import assert from 'node:assert/strict';
import test from 'node:test';
import { liquidJoin } from './liquid-join';

test('a liquid join only exists during separation and only across a visible gap', () => {
  for (const phase of [-1,0,1,2]) assert.equal(liquidJoin(60,20,phase),'');
  for (const gap of [-18,0,0.1]) assert.equal(liquidJoin(60,gap,0.3),'');
});

test('one connected surface splits once into two retracting tips inside the gap', () => {
  for (const [width, gap] of [[40,16],[68,34],[86,28]]) {
    let pieces = 1;
    for (let i = 1; i < 100; i++) {
      const path = liquidJoin(width,gap,i/100);
      const count = path.match(/M/g)?.length ?? 0;
      assert.ok(count >= pieces && count <= 2);
      pieces = count;
      assert.doesNotMatch(path, /NaN|Infinity/);
      // The only relative command is the straight edge across the base.
      const points = path.replace(/h[\d.]+/g,'').match(/-?[\d.]+/g)!.map(Number);
      for (let n = 0; n < points.length; n += 2) {
        assert.ok(Math.abs(points[n]) <= width);
        assert.ok(points[n+1] >= 0 && points[n+1] <= gap);
      }
    }
    assert.equal(pieces,2);
  }
});
