/**
 * Every view of every sample model, built from what the vendored language
 * server reports (not from captured fixtures): each id in a diagram graph is
 * unique, and each edge ends on something drawn. The notation fixtures have
 * no step parameters redefined by position or ends qualified through
 * features, so a server change could break those views unnoticed.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type { SysMLModelResult } from 'sysml-v2-lsp';
import type { DiagramGraph, GraphNode, GraphPort } from '../diagram/core/graph';
import { ModelIndex } from '../diagram/model/modelIndex';
import { buildDiagramGraph } from '../diagram/pipeline';
import { DEFAULT_NODE_OPTIONS } from '../diagram/views/common';
import { automaticViews, declaredViews, defaultViewKind, type ViewSpec } from '../diagram/views/viewSpec';

const { startLspSession } = require('../../scripts/lib/lspSession.cjs') as {
    startLspSession(root: string): Promise<{ model(file: string, scope?: string[]): Promise<SysMLModelResult>; close(): Promise<void> }>;
};

const SAMPLES = path.resolve(__dirname, '..', '..', 'samples');

/** The sample models: each file on its own, a folder as one model (as `scripts/diagram-gallery.cjs`). */
function sampleGroups(): { name: string; files: string[] }[] {
    const groups: { name: string; files: string[] }[] = [];
    for (const entry of fs.readdirSync(SAMPLES, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(SAMPLES, entry.name);
        if (entry.isDirectory()) {
            const files = fs.readdirSync(full).filter(name => /\.sysml$/i.test(name)).sort().map(name => path.join(full, name));
            if (files.length) groups.push({ name: entry.name, files });
        } else if (/\.sysml$/i.test(entry.name)) {
            groups.push({ name: entry.name, files: [full] });
        }
    }
    return groups;
}

/** Every declared view, and the automatic views of each package, definition and top-level usage with members. */
function modelViews(index: ModelIndex): ViewSpec[] {
    const views = [...declaredViews(index)];
    const seen = new Set(views.map(view => view.id));
    const visit = (element: ReturnType<ModelIndex['children']>[number]): void => {
        const own = element.kind === 'package' || element.kind === 'library package'
            || (defaultViewKind(element) && index.children(element.id).length > 0
                && (element.isDefinition || index.owner(element)?.kind === 'package'));
        if (own) {
            for (const view of automaticViews(index, element)) {
                if (!seen.has(view.id)) { seen.add(view.id); views.push(view); }
            }
        }
        for (const child of index.children(element.id)) visit(child);
    };
    for (const root of index.roots) visit(root);
    return views;
}

/** Every node, port and edge id of `graph`, in drawing order, with duplicates. */
function graphIds(graph: DiagramGraph): string[] {
    const ids: string[] = [];
    const port = (p: GraphPort): void => { ids.push(p.id); p.ports.forEach(port); };
    const node = (n: GraphNode): void => { ids.push(n.id); n.ports.forEach(port); n.children.forEach(node); };
    graph.nodes.forEach(node);
    ids.push(...graph.edges.map(edge => edge.id));
    return ids;
}

interface BuiltView { group: string; view: ViewSpec; graph: DiagramGraph }

suite('Sample models: every view built from the vendored language server', function () {
    this.timeout(120000);
    const built: BuiltView[] = [];

    suiteSetup(async function () {
        this.timeout(120000);
        const session = await startLspSession(SAMPLES);
        try {
            for (const group of sampleGroups()) {
                const models: SysMLModelResult[] = [];
                for (const file of group.files) models.push(await session.model(file, ['elements', 'relationships', 'diagnostics']));
                const index = new ModelIndex(models, group.files);
                for (const view of modelViews(index)) {
                    built.push({ group: group.name, view, graph: buildDiagramGraph(index, view, { ...DEFAULT_NODE_OPTIONS, maxRows: 0 }) });
                }
            }
        } finally {
            await session.close();
        }
    });

    test('builds views of every sample', () => {
        const groups = new Set(built.map(b => b.group));
        for (const group of sampleGroups()) assert.ok(groups.has(group.name), `${group.name} has views`);
        assert.ok(built.length > 100, `${built.length} views built`);
    });

    test('each id appears once in its diagram', () => {
        const problems: string[] = [];
        for (const { group, view, graph } of built) {
            const seen = new Set<string>();
            const repeated = new Set<string>();
            for (const id of graphIds(graph)) (seen.has(id) ? repeated : seen).add(id);
            if (repeated.size) problems.push(`${group} / ${view.name}: ${[...repeated].join(', ')}`);
        }
        assert.deepStrictEqual(problems, []);
    });

    test('each edge starts and ends on a node or port of its diagram', () => {
        const problems: string[] = [];
        for (const { group, view, graph } of built) {
            const drawn = new Set(graphIds(graph));
            for (const edge of graph.edges) {
                if (!drawn.has(edge.source) || !drawn.has(edge.target)) problems.push(`${group} / ${view.name}: ${edge.id}`);
            }
        }
        assert.deepStrictEqual(problems, []);
    });

    test('an end qualified through a part (`camera::optics`) is connected', () => {
        const ibd = built.filter(b => b.group === 'Camera Example' && b.view.kind === 'interconnection' && b.view.name === 'CameraSystemAssembly');
        assert.ok(ibd.length > 0, 'the camera assembly has an interconnection view');
        for (const { view, graph } of ibd) {
            assert.ok(graph.edges.some(edge => edge.source.includes('camera.optics') && edge.target.includes('camera.imaging')),
                `${view.name} connects camera.optics to camera.imaging`);
        }
    });
});
