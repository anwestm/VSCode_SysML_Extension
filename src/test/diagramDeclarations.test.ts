/**
 * An element declared in more than one document (a package split over files,
 * or the same file open from two folders) is found at the cursor in each of them.
 */
import * as assert from 'assert';
import { ModelIndex } from '../diagram/model/modelIndex';
import type { SysMLElementDTO } from 'sysml-v2-lsp';
import { declared, rel } from './helpers/dtos';

function range(startLine: number, endLine: number): SysMLElementDTO['range'] {
    return { start: { line: startLine, character: 0 }, end: { line: endLine, character: 1 } };
}

function element(type: string, name: string, lines: [number, number], children: SysMLElementDTO[] = []): SysMLElementDTO {
    return { ...declared(name), type, name, symbolId: `sym-${name}-${lines[0]}`, range: range(...lines), children, relationships: [], attributes: {} };
}

suite('Model index: declarations in several documents', () => {
    const first = 'file:///work/a.sysml';
    const second = 'file:///copy/Camera%20Example/a.sysml';
    const split = 'file:///work/b.sysml';
    const index = new ModelIndex([
        { version: 1, elements: [element('package', 'P', [0, 10], [element('part def', 'Assembly', [2, 8], [element('part', 'camera', [3, 4])])])] },
        { version: 1, elements: [element('package', 'P', [0, 10], [element('part def', 'Assembly', [2, 8], [element('part', 'camera', [3, 4])])])] },
        { version: 1, elements: [element('package', 'P', [0, 5], [element('part def', 'Other', [1, 3])])] },
    ], [first, second, split]);

    test('the same element is found in each document that declares it', () => {
        assert.strictEqual(index.elementAt(first, { line: 2, character: 5 })?.id, 'P::Assembly');
        assert.strictEqual(index.elementAt(second, { line: 2, character: 5 })?.id, 'P::Assembly');
        assert.strictEqual(index.elementAt(second, { line: 3, character: 2 })?.id, 'P::Assembly::camera');
    });

    test('a package split over files is found in each, with its own members', () => {
        assert.strictEqual(index.elementAt(split, { line: 0, character: 3 })?.id, 'P');
        assert.strictEqual(index.elementAt(split, { line: 2, character: 0 })?.id, 'P::Other');
        assert.ok(index.isDeclaredIn('P', first));
        assert.ok(index.isDeclaredIn('P', split));
        assert.ok(!index.isDeclaredIn('P::Other', first));
    });

    test('a package split over files is declared in every file the server lists, also in an index of one file', () => {
        const other = 'file:///work/c.sysml';
        const package_ = { ...element('package', 'Q', [0, 4], [element('part def', 'Here', [1, 2])]),
            declarations: [{ uri: split, range: range(0, 4) }, { uri: other, range: range(10, 20) }] };
        const single = new ModelIndex({ version: 1, elements: [package_] }, [split]);
        assert.ok(single.isDeclaredIn('Q', split));
        assert.ok(single.isDeclaredIn('Q', other));
        assert.strictEqual(single.elementAt(other, { line: 12, character: 0 })?.id, 'Q');
        assert.strictEqual(single.elementAt(split, { line: 1, character: 0 })?.id, 'Q::Here');
        // Listed once although each file's snapshot carries the same list.
        const both = new ModelIndex([{ version: 1, elements: [package_] }, { version: 1, elements: [package_] }], [split, other]);
        assert.strictEqual(both.elementAt(other, { line: 12, character: 0 })?.id, 'Q');
    });

    test('the element keeps its first declaration for navigation', () => {
        assert.strictEqual(index.get('P::Assembly')?.uri, first);
        assert.strictEqual(index.elementAt('file:///elsewhere.sysml', { line: 2, character: 5 }), undefined);
    });
});
