/**
 * The Model tree over the model the diagrams use (`ModelSource`): one
 * document, the whole model or the model by file, a package split over files
 * as one element, the items' labels, members, inherited features, properties
 * and relationships, view modes and lifecycle.
 */

import * as assert from 'assert';
import * as vscode from 'vscode';
import type { SysMLElementDTO, SysMLModelResult } from 'sysml-v2-lsp';
import { ModelIndex } from '../diagram/model/modelIndex';
import {
    FileTreeItem,
    ModelExplorerProvider,
    ModelTreeItem,
    PropertyTreeItem,
    RelationshipTreeItem,
} from '../explorer/modelExplorerProvider';
import type { ModelSource } from '../panels/modelSource';
import { declared, rel } from './helpers/dtos';

const RANGE = { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } };

function element(type: string, name: string, extra: Partial<SysMLElementDTO> = {}): SysMLElementDTO {
    return { ...declared(name), type, name, symbolId: name, range: RANGE, children: [], attributes: {}, relationships: [], ...extra };
}

function model(elements: SysMLElementDTO[], stats?: Partial<NonNullable<SysMLModelResult['stats']>>): SysMLModelResult {
    return { version: 1, elements, relationships: [],
        stats: { totalElements: elements.length, resolvedElements: elements.length, unresolvedElements: 0, parseTimeMs: 5, modelBuildTimeMs: 3, ...stats } };
}

/** A model source over these files' models, which can change. */
function source(files: Record<string, SysMLModelResult>, unavailable: string[] = []) {
    const changed = new vscode.EventEmitter<void>();
    let current = files;
    let notReady = unavailable;
    const fake: ModelSource & { set(files: Record<string, SysMLModelResult>, unavailable?: string[]): void } = {
        files: async () => Object.keys(current).map(uri => vscode.Uri.parse(uri)),
        index: async () => new ModelIndex(Object.values(current), Object.keys(current)),
        stats: uri => uri === undefined
            ? Object.values(current).reduce((sum, m) => ({ ...sum, totalElements: sum.totalElements + (m.stats?.totalElements ?? 0) }),
                { totalElements: 0, resolvedElements: 0, unresolvedElements: 0, parseTimeMs: 0, modelBuildTimeMs: 0 })
            : current[uri]?.stats,
        unavailable: () => notReady,
        onDidChange: changed.event,
        set(next, unavailableNext = []) { current = next; notReady = unavailableNext; changed.fire(); },
    };
    return fake;
}

function document(uri: string) {
    return { uri: vscode.Uri.parse(uri), languageId: 'sysml', fileName: uri.split('/').pop(), isClosed: false } as unknown as vscode.TextDocument;
}

const labels = (items: vscode.TreeItem[]) => items.map(item => item.label);

suite('ModelExplorerProvider', () => {

    suite('one document', () => {
        test('shows what the document declares and fires a tree change', async () => {
            const provider = new ModelExplorerProvider(source({
                'file:///a.sysml': model([element('package', 'VehicleModel'), element('part def', 'Vehicle')]),
                'file:///b.sysml': model([element('package', 'Other')]),
            }));
            let fired = false;
            provider.onDidChangeTreeData(() => { fired = true; });
            await provider.loadDocument(document('file:///a.sysml'));
            assert.ok(fired);
            assert.strictEqual(provider.isWorkspaceMode(), false);
            assert.deepStrictEqual(labels(provider.getChildren()), ['VehicleModel', 'Vehicle']);
            assert.ok(provider.getChildren().every(item => item instanceof ModelTreeItem));
        });

        test('gives the document\'s statistics', async () => {
            const provider = new ModelExplorerProvider(source({ 'file:///a.sysml': model([element('part', 'A')], { totalElements: 10, parseTimeMs: 42 }) }));
            await provider.loadDocument(document('file:///a.sysml'));
            assert.strictEqual(provider.getLastStats()?.totalElements, 10);
            assert.strictEqual(provider.getLastStats()?.parseTimeMs, 42);
        });
    });

    suite('the whole model', () => {
        const files = () => ({
            'file:///a.sysml': model([element('package', 'P', { declarations: [{ uri: 'file:///a.sysml', range: RANGE }, { uri: 'file:///b.sysml', range: RANGE }],
                children: [element('part', 'A')] })]),
            'file:///b.sysml': model([element('package', 'P', { declarations: [{ uri: 'file:///a.sysml', range: RANGE }, { uri: 'file:///b.sysml', range: RANGE }],
                children: [element('part', 'B')] }), element('part def', 'Engine')]),
        });

        test('shows a package split over files once, with the members of every file', async () => {
            const provider = new ModelExplorerProvider(source(files()));
            await provider.loadWorkspaceModel([]);
            assert.ok(provider.isWorkspaceMode());
            assert.ok(provider.hasWorkspaceModel());
            const roots = provider.getChildren();
            assert.deepStrictEqual(labels(roots), ['P', 'Engine']);
            assert.deepStrictEqual(labels(provider.getChildren(roots[0]).filter(item => item instanceof ModelTreeItem)), ['A', 'B']);
        });

        test('by file, shows each file with what it declares', async () => {
            const provider = new ModelExplorerProvider(source(files()));
            await provider.loadWorkspaceModel([]);
            provider.setWorkspaceViewMode('byFile');
            const fileItems = provider.getChildren();
            assert.ok(fileItems.every(item => item instanceof FileTreeItem));
            assert.deepStrictEqual(labels(fileItems), ['a.sysml', 'b.sysml']);
            const inB = provider.getChildren(fileItems[1]);
            assert.deepStrictEqual(labels(inB), ['P', 'Engine']);
            assert.deepStrictEqual(labels(provider.getChildren(inB[0]).filter(item => item instanceof ModelTreeItem)), ['B'],
                'the package in b.sysml shows the members declared there');
        });

        test('sums the statistics of the files', async () => {
            const provider = new ModelExplorerProvider(source(files()));
            await provider.loadWorkspaceModel([]);
            assert.strictEqual(provider.getLastStats()?.totalElements, 3);
        });

        test('is incomplete while the language server has not parsed every file', async () => {
            const models = source(files(), ['file:///b.sysml']);
            const provider = new ModelExplorerProvider(models);
            await provider.loadWorkspaceModel([]);
            assert.ok(provider.hasUnavailableWorkspaceFiles());
            assert.ok(!provider.hasWorkspaceModel());
            models.set(files());
            await provider.loadWorkspaceModel([]);
            assert.ok(provider.hasWorkspaceModel());
        });

        test('cancelled loads and replaced trees are not reused as a completed workspace model', async () => {
            const provider = new ModelExplorerProvider(source(files()));
            await provider.loadWorkspaceModel([]);
            const cancellation = new vscode.CancellationTokenSource();
            cancellation.cancel();
            await provider.loadWorkspaceModel([], cancellation.token);
            assert.ok(!provider.hasWorkspaceModel());
            await provider.loadWorkspaceModel([]);
            assert.ok(provider.hasWorkspaceModel());
            await provider.loadDocument(document('file:///a.sysml'));
            assert.ok(!provider.hasWorkspaceModel());
            await provider.loadWorkspaceModel([]);
            provider.clear();
            assert.ok(!provider.hasWorkspaceModel());
            assert.deepStrictEqual(provider.getChildren(), []);
        });

        test('shows the model again when it changes', async () => {
            const models = source(files());
            const provider = new ModelExplorerProvider(models);
            await provider.loadWorkspaceModel([]);
            const shown = new Promise<void>(resolve => provider.onDidChangeTreeData(() => resolve()));
            models.set({ 'file:///c.sysml': model([element('package', 'Q')]) });
            await shown;
            assert.deepStrictEqual(labels(provider.getChildren()), ['Q']);
            provider.dispose();
        });
    });

    suite('items', () => {
        const index = new ModelIndex(model([
            element('part def', 'Vehicle', { children: [element('attribute', 'speed')] }),
            element('part', 'car', {
                attributes: { multiplicity: '2', value: 'x' },
                relationships: [rel({ type: 'typing', source: 'car', sourceId: 'car', target: 'Vehicle', targetId: 'Vehicle' })],
                inheritedMembers: [{ id: 'speed', visibility: 'public' }],
            }),
            element('part', 'broken', { relationships: [rel({ type: 'specializes', source: 'broken', target: 'Missing' })] }),
        ]), ['file:///test.sysml']);
        const item = (id: string) => new ModelTreeItem(index.require(id), index);

        test('a usage is shown as "name : Type [mult]" with its kind', () => {
            assert.strictEqual(item('car').label, 'car : Vehicle [2]');
            assert.match(String(item('car').description), /^part/);
        });

        test('a member, an inherited feature, a property and a relationship are listed under it', () => {
            const children = item('car').children(index);
            assert.ok(children.some(child => child instanceof ModelTreeItem && child.inherited && child.label === '^speed'),
                'its definition\'s features, as the language server reports what it inherits');
            assert.ok(children.some(child => child instanceof PropertyTreeItem && child.label === 'multiplicity: 2'));
            const typing = children.find(child => child instanceof RelationshipTreeItem) as RelationshipTreeItem;
            assert.strictEqual(typing.label, 'typing: Vehicle');
            assert.strictEqual(typing.description, undefined, 'resolved');
            assert.deepStrictEqual(labels(item('Vehicle').children(index)), ['speed']);
        });

        test('a relationship the language server does not resolve says so, and opens its owner', () => {
            const relationship = item('broken').children(index).find(child => child instanceof RelationshipTreeItem) as RelationshipTreeItem;
            assert.strictEqual(relationship.description, 'unresolved');
            assert.strictEqual(relationship.command?.title, 'Jump to Parent Definition');
        });

        test('an element opens its declaration, and a leaf does not expand', () => {
            const speed = item('Vehicle::speed');
            assert.strictEqual(speed.command?.command, 'sysml.jumpToDefinition');
            assert.strictEqual(speed.elementUri.toString(), 'file:///test.sysml');
            assert.strictEqual(speed.collapsibleState, vscode.TreeItemCollapsibleState.None);
            assert.strictEqual(item('Vehicle').collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
        });

        test('a package is a package node; a file node shows its count', () => {
            const packages = new ModelIndex(model([element('package', 'P')]), ['file:///p.sysml']);
            assert.strictEqual(new ModelTreeItem(packages.roots[0], packages).contextValue, 'sysmlPackage');
            const file = new FileTreeItem(vscode.Uri.parse('file:///workspace/model.sysml'), 5);
            assert.strictEqual(file.label, 'model.sysml');
            assert.strictEqual(file.description, '5 elements');
            assert.strictEqual(file.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
        });
    });

    suite('view mode', () => {
        test('is one model by default, and toggles or is set', () => {
            const provider = new ModelExplorerProvider(source({}));
            assert.strictEqual(provider.getWorkspaceViewMode(), 'bySemantic');
            provider.toggleWorkspaceViewMode();
            assert.strictEqual(provider.getWorkspaceViewMode(), 'byFile');
            provider.setWorkspaceViewMode('bySemantic');
            assert.strictEqual(provider.getWorkspaceViewMode(), 'bySemantic');
        });
    });
});
