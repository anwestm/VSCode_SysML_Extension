/**
 * The sample models through the installed language server: every declared
 * and automatic view of each model draws a graph whose node and pin ids are
 * unique and whose edges end on them, and Impact Analysis and the Model
 * Workbench resolve what the language server resolves. The notation
 * fixtures cover one construct each; the samples combine them as users write
 * models (parameters redeclared in an action usage, ends written with `::`,
 * quoted names).
 */
import * as assert from 'assert';
import { ChildProcess, fork } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import {
    createMessageConnection, IPCMessageReader, IPCMessageWriter, MessageConnection,
} from 'vscode-jsonrpc/node';
import type { SysMLModelResult } from 'sysml-v2-lsp';
import { buildArchitectureGraph } from '../architecture/architectureGraph';
import type { DiagramGraph, GraphNode, GraphPort } from '../diagram/core/graph';
import { ModelIndex, type ModelElement } from '../diagram/model/modelIndex';
import { buildDiagramGraph } from '../diagram/pipeline';
import { DEFAULT_NODE_OPTIONS } from '../diagram/views/common';
import { automaticViews, declaredViews, defaultViewKind, type ViewSpec } from '../diagram/views/viewSpec';
import { buildSnapshot } from '../modelEditing/workbenchModel';

const SAMPLES = path.resolve(__dirname, '..', '..', 'samples');

interface SampleModel {
    readonly name: string;
    readonly files: readonly string[];
    readonly models: readonly SysMLModelResult[];
}

/** Each file of `samples/` on its own, and each folder as one model. */
function sampleGroups(): { name: string; files: string[] }[] {
    const groups: { name: string; files: string[] }[] = [];
    for (const entry of fs.readdirSync(SAMPLES, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(SAMPLES, entry.name);
        if (entry.isDirectory()) {
            const files = fs.readdirSync(full).filter(name => name.endsWith('.sysml')).sort().map(name => path.join(full, name));
            if (files.length) groups.push({ name: entry.name, files });
        } else if (entry.name.endsWith('.sysml')) {
            groups.push({ name: entry.name, files: [full] });
        }
    }
    return groups;
}

/** Every declared view, and the automatic views of each package and of each definition and top-level usage with members. */
function views(index: ModelIndex): ViewSpec[] {
    const result = declaredViews(index);
    const seen = new Set(result.map(view => view.id));
    const visit = (element: ModelElement): void => {
        const own = element.kind === 'package' || element.kind === 'library package'
            || (defaultViewKind(element) && index.children(element.id).length > 0
                && (element.isDefinition || index.owner(element)?.kind === 'package'));
        if (own) {
            for (const view of automaticViews(index, element)) {
                if (!seen.has(view.id)) {
                    seen.add(view.id);
                    result.push(view);
                }
            }
        }
        index.children(element.id).forEach(visit);
    };
    index.roots.forEach(visit);
    return result;
}

/** The ids of a graph's nodes and pins, each as often as it occurs. */
function ids(graph: DiagramGraph): string[] {
    const out: string[] = [];
    const port = (p: GraphPort): void => { out.push(p.id); p.ports.forEach(port); };
    const node = (n: GraphNode): void => { out.push(n.id); n.ports.forEach(port); n.children.forEach(node); };
    graph.nodes.forEach(node);
    return out;
}

function findNode(graph: DiagramGraph, id: string): GraphNode | undefined {
    const visit = (nodes: readonly GraphNode[]): GraphNode | undefined => {
        for (const n of nodes) {
            if (n.id === id) return n;
            const found = visit(n.children);
            if (found) return found;
        }
        return undefined;
    };
    return visit(graph.nodes);
}

suite('Sample models through the installed language server', function () {
    this.timeout(120000);
    let child: ChildProcess;
    let connection: MessageConnection;
    const samples: SampleModel[] = [];
    const uriOf = (file: string): string => pathToFileURL(file).toString();

    suiteSetup(async () => {
        child = fork(require('sysml-v2-lsp').serverPath, ['--node-ipc'], { silent: true });
        connection = createMessageConnection(new IPCMessageReader(child), new IPCMessageWriter(child));
        connection.onRequest('client/registerCapability', () => null);
        connection.onRequest('workspace/configuration', (params: { items: unknown[] }) => params.items.map(() => ({})));
        connection.listen();
        const rootUri = uriOf(SAMPLES);
        await connection.sendRequest('initialize', {
            processId: process.pid, rootUri, capabilities: {}, workspaceFolders: [{ uri: rootUri, name: 'samples' }],
        });
        await connection.sendNotification('initialized', {});
        const groups = sampleGroups();
        for (const file of groups.flatMap(group => group.files)) {
            await connection.sendNotification('textDocument/didOpen', {
                textDocument: { uri: uriOf(file), languageId: 'sysml', version: 1, text: fs.readFileSync(file, 'utf8') },
            });
        }
        for (const group of groups) {
            const models: SysMLModelResult[] = [];
            for (const file of group.files) {
                models.push(await connection.sendRequest<SysMLModelResult>('sysml/model', {
                    textDocument: { uri: uriOf(file) }, scope: ['elements', 'relationships', 'diagnostics'],
                }));
            }
            samples.push({ ...group, models });
        }
    });

    suiteTeardown(async () => {
        try {
            if (connection && child?.exitCode === null) {
                await connection.sendRequest('shutdown');
                await connection.sendNotification('exit');
            }
        } finally {
            connection?.dispose();
            if (child?.exitCode === null) child.kill();
        }
    });

    const indexOf = (sample: SampleModel): ModelIndex => new ModelIndex(sample.models, sample.files.map(uriOf));
    const sample = (name: string): SampleModel => {
        const found = samples.find(s => s.name === name);
        assert.ok(found, `sample ${name}`);
        return found;
    };

    test('every view draws unique node and pin ids, and edges between them', () => {
        assert.ok(samples.length >= 10, 'the sample models');
        let drawn = 0;
        for (const s of samples) {
            const index = indexOf(s);
            for (const view of views(index)) {
                const graph = buildDiagramGraph(index, view, { ...DEFAULT_NODE_OPTIONS, maxRows: 0 });
                const all = ids(graph);
                const repeated = [...new Set(all.filter((id, i) => all.indexOf(id) !== i))];
                assert.deepStrictEqual(repeated, [], `${s.name}, ${view.id}: ids drawn more than once`);
                const known = new Set(all);
                for (const edge of graph.edges) {
                    assert.ok(known.has(edge.source) && known.has(edge.target), `${s.name}, ${view.id}: edge ${edge.id} ends on nothing drawn`);
                }
                drawn++;
            }
        }
        assert.ok(drawn > 150, `${drawn} views`);
    });

    test('an action usage that declares its definition\'s parameters again shows each pin once', () => {
        const index = indexOf(sample('rc-car.sysml'));
        const view = automaticViews(index, index.require('RemoteControlCar::throttleToWheel'))[0];
        const decode = findNode(buildDiagramGraph(index, view, DEFAULT_NODE_OPTIONS), 'RemoteControlCar::throttleToWheel.decode');
        assert.deepStrictEqual(decode?.ports.map(port => port.id), [
            'RemoteControlCar::throttleToWheel.decode.pwmSignal', 'RemoteControlCar::throttleToWheel.decode.throttlePercent',
        ]);
    });

    test('connections whose ends are written with :: are drawn', () => {
        const index = indexOf(sample('Camera Example'));
        const view = automaticViews(index, index.require('CameraTestIBD::CameraSystemAssembly'))[0];
        const graph = buildDiagramGraph(index, view, DEFAULT_NODE_OPTIONS);
        const connections = graph.edges.filter(edge => edge.elementId?.startsWith('CameraTestIBD::CameraSystemAssembly::'));
        assert.strictEqual(connections.length, 4, `${connections.length} connections`);
    });

    test('Impact Analysis and the Workbench resolve a satisfied viewpoint with a quoted name', () => {
        const s = sample('view-showcase.sysml');
        const texts = s.files.map(file => fs.readFileSync(file, 'utf8'));
        const graph = buildArchitectureGraph(s.files.map((file, i) => ({
            uri: uriOf(file), label: path.basename(file), version: 1,
            elements: s.models[i].elements ?? [], relationships: s.models[i].relationships ?? [],
        })));
        const name = new Map(graph.nodes.map(node => [node.id, node.qualifiedName]));
        const satisfied = graph.edges.filter(edge => edge.kind === 'satisfy').map(edge => `${name.get(edge.source)} -> ${name.get(edge.target)}`);
        assert.ok(satisfied.includes("ViewShowcase::'Structural Parts' -> ViewShowcase::'structural overview'"), satisfied.join('\n'));
        const snapshot = buildSnapshot(s.files.map((file, i) => ({
            uri: uriOf(file), label: path.basename(file), version: 1, text: texts[i], model: s.models[i],
        })));
        const links = snapshot.links.filter(link => link.kind === 'satisfy');
        assert.ok(links.length >= 2 && links.every(link => link.sourceId && link.targetId), JSON.stringify(links));
    });
});
