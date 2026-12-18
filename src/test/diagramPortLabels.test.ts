/**
 * Port names drawn inside the box each port belongs to (`portLabels: inside`): in every fixture the names
 * lie inside their box, clear of its name compartment and of each other, the layout stays well formed, and
 * the choice is kept in the layout file and in Markdown fences.
 */
import * as assert from 'assert';
import { minimumSize } from '../diagram/layout/editing';
import { balancePortSides } from '../diagram/layout/layout';
import { DEFAULT_METRICS } from '../diagram/layout/metrics';
import {
    parseLayoutFile, serializeLayoutFile, snapshotPositions, withDirection, withoutPlacements, withPortLabels, withViewPositions, type ViewPositions,
} from '../diagram/layout/positions';
import { parseFence } from '../markdown/fenceParser';
import { allNodes, assertWellFormed, overlaps } from './helpers/layoutChecks';
import { FixedWidthMeasurer } from '../diagram/notation/text';
import { fixtureNames, renderFixture } from './helpers/notationFixtures';

suite('Port names inside the box', () => {
    test('every name lies inside its box, clear of the name compartment and of the other names', async function () {
        this.timeout(120000);
        let checked = 0;
        for (const name of fixtureNames()) {
            const r = await renderFixture(name, { portLabels: 'inside' });
            assertWellFormed(r, `${name} (inside)`);
            for (const { node } of allNodes(r.layout)) {
                const beside = node.ports.filter(port => port.labelPlacement === 'beside' && port.label);
                for (const port of beside) {
                    const label = port.label!.box;
                    const where = `${name}: the name of ${port.port.id}`;
                    assert.ok(label.x >= node.box.x - 0.5 && label.x + label.width <= node.box.x + node.box.width + 0.5, `${where} lies inside ${node.node.id} sideways`);
                    assert.ok(label.y + label.height <= node.box.y + node.box.height + 0.5, `${where} lies above the bottom of ${node.node.id}`);
                    if (!node.children.length) assert.ok(label.y >= node.box.y + node.measure.headerHeight - 0.5, `${where} is clear of the name compartment`);
                    for (const other of beside) {
                        if (other !== port) assert.ok(!overlaps(label, other.label!.box), `${where} clear of the name of ${other.port.id}`);
                    }
                    checked++;
                }
            }
        }
        assert.ok(checked > 40, `names checked: ${checked}`);
    });

    test('a box dragged by hand keeps its names inside and the layout well formed', async function () {
        this.timeout(120000);
        for (const name of fixtureNames()) {
            const r = await renderFixture(name, { portLabels: 'inside' });
            const target = allNodes(r.layout).find(({ node, parent }) => node.ports.some(port => port.labelPlacement === 'beside') && !parent?.node.lanes && !parent?.node.regions);
            if (!target) continue;
            const positions = snapshotPositions(r.layout, { [target.node.node.id]: { x: 20, y: 0 } }, 10);
            const moved = await renderFixture(name, { portLabels: 'inside' }, positions);
            assertWellFormed(moved, `${name} (inside, dragged)`);
            const node = allNodes(moved.layout).find(entry => entry.node.node.id === target.node.node.id)!.node;
            for (const port of node.ports.filter(entry => entry.labelPlacement === 'beside' && entry.label)) {
                assert.ok(port.label!.box.x >= node.box.x - 0.5 && port.label!.box.x + port.label!.box.width <= node.box.x + node.box.width + 0.5, `${name}: ${port.port.id} stays inside after a drag`);
            }
        }
    });

    test('outside stays the default: no name is inside unless the notation puts it there', async () => {
        const r = await renderFixture('t15-action-parameters');
        for (const { node } of allNodes(r.layout)) for (const port of node.ports) assert.notStrictEqual(port.labelPlacement, 'beside');
    });

    test('an action holds its parameter names, on the left for in and on the right for out, in rows', async () => {
        const r = await renderFixture('t15-action-parameters', { portLabels: 'inside' });
        const action = allNodes(r.layout).find(({ node }) => node.node.id.endsWith('.action1'))!.node;
        const [param1, param2] = ['param1', 'param2'].map(n => action.ports.find(port => port.port.id.endsWith(`.${n}`))!);
        assert.strictEqual(param1.side, 'left');
        assert.strictEqual(param2.side, 'right');
        assert.ok(action.box.width >= param1.label!.box.width + param2.label!.box.width, 'the box is as wide as the two names of its row');
        assert.ok(Math.abs(param1.box.y - param2.box.y) < 1, 'the two ports share a row');
    });

    test('a view chooses its own: the choice in the layout file wins over the setting both ways', async () => {
        const inside = await renderFixture('t15-action-parameters', { portLabels: 'inside' }, { nodes: {}, portLabels: 'outside' });
        assert.ok(!allNodes(inside.layout).some(({ node }) => node.ports.some(port => port.labelPlacement === 'beside')));
        const outside = await renderFixture('t15-action-parameters', {}, { nodes: {}, portLabels: 'inside' });
        assert.ok(allNodes(outside.layout).some(({ node }) => node.ports.some(port => port.labelPlacement === 'beside')));
    });

    test('a box is never resized smaller than its names', async () => {
        const r = await renderFixture('t15-action-parameters', { portLabels: 'inside' });
        const action = allNodes(r.layout).find(({ node }) => node.node.id.endsWith('.action1'))!.node;
        const min = minimumSize(action);
        assert.ok(min.width >= action.ports.reduce((sum, port) => sum + (port.label?.box.width ?? 0), 0));
        assert.ok(min.height > action.measure.headerHeight);
    });

    test('ports that nothing places go to the side that keeps the box smaller (short names: one on each side)', async () => {
        const r = await renderFixture('t09-part-with-ports', { portLabels: 'inside' });
        const part = r.graph.nodes[0];
        const free = { ...part, ports: part.ports.filter(port => !port.ports.length).map(port => ({
            ...port, side: 'left' as const, production: 'port-l' as const, sideFree: true, label: [{ role: 'port-label' as const, segments: [{ text: 'a', kind: 'plain' as const }] }],
        })) };
        const balanced = balancePortSides({ ...r.graph, nodes: [free] }, new FixedWidthMeasurer(12), DEFAULT_METRICS).nodes[0];
        assert.deepStrictEqual(new Set(balanced.ports.map(port => port.side)), new Set(['left', 'right']));
        for (const port of balanced.ports) assert.strictEqual(port.production, `port-${port.side[0]}`);
        const fixed = balancePortSides({ ...r.graph, nodes: [{ ...free, ports: free.ports.map(port => ({ ...port, sideFree: false })) }] }, new FixedWidthMeasurer(12), DEFAULT_METRICS).nodes[0];
        assert.ok(fixed.ports.every(port => port.side === 'left'), 'ports something places keep their side');
    });
});

suite('Port names inside: the choice is kept', () => {
    const positions: ViewPositions = { nodes: { A: { x: 1, y: 2 } }, direction: 'right', portLabels: 'inside' };

    test('round-trips through the layout file; unknown values are ignored', () => {
        const file = withViewPositions({ version: 2, views: {} }, 'v', positions);
        const text = serializeLayoutFile(file);
        assert.ok(text.includes('"portLabels": "inside"'));
        assert.deepStrictEqual(parseLayoutFile(text), file);
        assert.strictEqual(parseLayoutFile('{"version":2,"views":{"v":{"portLabels":"sideways","direction":"down","nodes":{}}}}').views.v.portLabels, undefined);
    });

    test('a view with only the choice is kept; changing it lets go of what was placed by hand, not the rest', () => {
        const only = withPortLabels(undefined, 'inside');
        assert.ok(withViewPositions({ version: 2, views: {} }, 'v', only).views.v);
        const changed = withPortLabels(positions, 'outside');
        assert.deepStrictEqual(changed, { nodes: {}, direction: 'right', portLabels: 'outside' });
        assert.deepStrictEqual(withPortLabels(changed, undefined), { nodes: {}, direction: 'right' });
        assert.deepStrictEqual(withDirection(positions, 'down'), { nodes: {}, direction: 'down', portLabels: 'inside' });
        assert.deepStrictEqual(withoutPlacements(positions), { nodes: {}, direction: 'right', portLabels: 'inside' });
    });

    test('a Markdown fence takes portLabels', () => {
        assert.strictEqual(parseFence('model: a.sysml\nportLabels: inside').portLabels, 'inside');
        assert.throws(() => parseFence('model: a.sysml\nportLabels: left'));
    });
});
