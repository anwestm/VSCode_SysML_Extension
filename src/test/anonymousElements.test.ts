/**
 * Tests for anonymous-element handling with sysml-v2-lsp 0.33+ `sysml/model`
 * output: `displayName` and `symbolId`, as the Model tree shows them.
 */

import * as assert from 'assert';
import { ModelIndex } from '../diagram/model/modelIndex';
import { ModelTreeItem } from '../explorer/modelTreeItem';
import { displayNameOf } from '../providers/modelNames';
import type { SysMLElementDTO } from 'sysml-v2-lsp';
import { declared, rel } from './helpers/dtos';

const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } };

let nextSymbol = 0;

function dto(overrides: Partial<SysMLElementDTO>): SysMLElementDTO {
    return {
        ...declared(''),
        symbolId: `sym-${++nextSymbol}`,
        type: 'part',
        name: '',
        range,
        children: [],
        attributes: {},
        relationships: [],
        ...overrides,
    };
}

/** An anonymous typed part as reported by 0.33: `part : Engine[2];` */
const anonymousPart = (symbolId: string) => dto({
    displayName: ': Engine[2]',
    symbolId,
    attributes: { partType: 'Engine', multiplicity: '2', isAnonymous: true },
    relationships: [rel({ type: 'typing', source: '', sourceId: symbolId, target: 'Engine' })],
});

suite('Anonymous element names (sysml-v2-lsp 0.33+)', () => {

    test('displayNameOf is the display name the server reports', () => {
        assert.strictEqual(displayNameOf(dto({ name: '', displayName: 'x\u2192y' })), 'x\u2192y');
        assert.strictEqual(displayNameOf(dto({ ...declared('engine'), name: 'engine' })), 'engine');
    });

    test('Model Explorer shows an anonymous element by its display name without repeating its type', () => {
        const index = new ModelIndex({ version: 1, elements: [anonymousPart('id-a')], relationships: [] }, ['file:///test.sysml']);
        const [part] = index.roots;
        assert.strictEqual(new ModelTreeItem(part, index).label, ': Engine[2]');
    });

    test('Model Explorer keeps named labels as "name : Type [mult]"', () => {
        const index = new ModelIndex({ version: 1, elements: [dto({
            ...declared('e'), name: 'e', displayName: 'e', symbolId: 'id-e',
            attributes: { multiplicity: '1' }, relationships: [rel({ type: 'typing', source: 'e', sourceId: 'id-e', target: 'Engine' })],
        })], relationships: [] }, ['file:///test.sysml']);
        assert.strictEqual(new ModelTreeItem(index.roots[0], index).label, 'e : Engine [1]');
    });

    test('a package in two files keeps distinct anonymous children', () => {
        const index = new ModelIndex([
            { version: 1, elements: [dto({ ...declared('P'), type: 'package', name: 'P', displayName: 'P', symbolId: 'P', children: [anonymousPart('id-a')] })], relationships: [] },
            { version: 1, elements: [dto({ ...declared('P'), type: 'package', name: 'P', displayName: 'P', symbolId: 'P', children: [anonymousPart('id-b')] })], relationships: [] },
        ], ['file:///a.sysml', 'file:///b.sysml']);
        assert.strictEqual(index.roots.length, 1);
        assert.strictEqual(new ModelTreeItem(index.roots[0], index).children(index).filter(item => item instanceof ModelTreeItem).length, 2);
    });
});
