import * as assert from 'assert';
import { snapshotPositions } from '../diagram/layout/positions';
import { fixtureNames, renderFixture } from './helpers/notationFixtures';
import { allNodes, assertWellFormed, nodesCrossed } from './helpers/layoutChecks';

suite('proto eval', () => {
    test('report', async function () {
        this.timeout(600000);
        let stable = 0, total = 0, drags = 0, malformed = 0, crossed = 0, crashed = 0, ordered = 0, orderable = 0;
        const unstable: string[] = [], bad: string[] = [];
        for (const name of fixtureNames()) {
            let a;
            try { a = await renderFixture(name); } catch { continue; }
            if (a.layout.graph.layout === 'sequence') continue;
            total++;
            const b = await renderFixture(name, {}, snapshotPositions(a.layout));
            const same = a.scene.nodes.every(n => {
                const m = b.scene.nodes.find(x => x.id === n.id);
                return m && Math.abs(m.box.x - n.box.x) < 1 && Math.abs(m.box.y - n.box.y) < 1;
            });
            if (same) stable++; else unstable.push(name);
            const movable = allNodes(a.layout).filter(({ parent }) => !parent?.node.lanes && !parent?.node.regions);
            for (const { node, parent } of movable.slice(0, 6)) {
                drags++;
                // Drag past the next sibling across the flow (swap order with it).
                const siblings = (parent ? parent.children : a.layout.nodes).filter(s => s !== node);
                const down = a.layout.graph.layout !== undefined;
                void down;
                const parentBox = parent?.box ?? a.layout.frame.box;
                const other = siblings.find(s => Math.abs(s.box.y - node.box.y) < 5 && s.box.x > node.box.x)
                    ?? siblings.find(s => Math.abs(s.box.x - node.box.x) < 5 && s.box.y > node.box.y);
                const target = other
                    ? (Math.abs(other.box.y - node.box.y) < 5
                        ? { x: other.box.x - parentBox.x + other.box.width + 10, y: node.box.y - parentBox.y }
                        : { x: node.box.x - parentBox.x, y: other.box.y - parentBox.y + other.box.height + 10 })
                    : { x: node.box.x - parentBox.x + 140, y: node.box.y - parentBox.y + 90 };
                const offset = { x: target.x - (node.box.x - parentBox.x), y: target.y - (node.box.y - parentBox.y) };
                let r;
                try { r = await renderFixture(name, {}, snapshotPositions(a.layout, { [node.node.id]: offset })); } catch (e) { crashed++; bad.push(`${name} ${node.node.id}: crash ${e}`); continue; }
                try { assertWellFormed(r, name); } catch (e) { malformed++; bad.push(`${name} ${node.node.id}: ${(e as Error).message.slice(0, 160)}`); }
                if (nodesCrossed(r).length) crossed++;
                if (other) {
                    orderable++;
                    const n2 = r.scene.nodes.find(x => x.id === node.node.id)!;
                    const o2 = r.scene.nodes.find(x => x.id === other.node.id)!;
                    const horizontal = Math.abs(other.box.y - node.box.y) < 5;
                    if (horizontal ? n2.box.x > o2.box.x : n2.box.y > o2.box.y) ordered++;
                }
            }
        }
        console.log(JSON.stringify({ total, stable, drags, malformed, crossed, crashed, orderable, ordered }));
        console.log('UNSTABLE', unstable.join(' '));
        console.log(bad.slice(0, 40).join('\n'));
        assert.ok(true);
    });
});
