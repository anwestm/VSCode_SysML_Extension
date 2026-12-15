/**
 * Parse lifecycle of the Model tree and the model it shows.
 *
 * The Model tree shows the model the diagrams use (`WorkspaceModel`, through
 * `ModelSource`); it no longer requests models itself. Covered here:
 *
 *   A. Model tree loads: the latest load wins, cancellation and closed
 *      documents leave nothing behind, a failure leaves no stuck state.
 *   B. The statistics `notifyServerParseDone` and the status bar read.
 *   C. `WorkspaceModel`: concurrent loads share one request per file, a file
 *      the server has not parsed yet is asked for again, a file that fails is
 *      left out, and the statistics are summed.
 */

import * as assert from 'assert';
import * as vscode from 'vscode';
import type { SysMLElementDTO, SysMLModelResult } from 'sysml-v2-lsp';
import { WorkspaceModel } from '../diagram/host/workspaceModel';
import { ModelIndex } from '../diagram/model/modelIndex';
import { ModelExplorerProvider } from '../explorer/modelExplorerProvider';
import type { ModelSource } from '../panels/modelSource';
import type { LspModelProvider } from '../providers/lspModelProvider';
import { declared } from './helpers/dtos';

const RANGE = { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } };

function part(name: string): SysMLElementDTO {
    return { ...declared(name), type: 'part', name, symbolId: name, range: RANGE, children: [], attributes: {}, relationships: [] };
}

function stats(totalElements: number): NonNullable<SysMLModelResult['stats']> {
    return { totalElements, resolvedElements: totalElements, unresolvedElements: 0, parseTimeMs: 1, modelBuildTimeMs: 1 };
}

function result(names: string[], version = 1): SysMLModelResult {
    return { version, elements: names.map(part), relationships: [], stats: stats(names.length) };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

/** A model source whose next index can be held back or made to fail. */
function controllableSource(files: Record<string, string[]>) {
    const changed = new vscode.EventEmitter<void>();
    let pending: ReturnType<typeof deferred<ModelIndex>> | undefined;
    let failure: Error | undefined;
    const build = () => new ModelIndex(Object.values(files).map(names => result(names)), Object.keys(files));
    const source: ModelSource & { hold(): void; release(): void; failNext(error: Error): void; requests: number } = {
        requests: 0,
        files: async () => Object.keys(files).map(uri => vscode.Uri.parse(uri)),
        index: async () => {
            source.requests++;
            if (failure) { const error = failure; failure = undefined; throw error; }
            return pending ? pending.promise : build();
        },
        stats: uri => uri === undefined ? stats(Object.values(files).flat().length) : files[uri] && stats(files[uri].length),
        onDidChange: changed.event,
        hold() { pending = deferred<ModelIndex>(); },
        release() { const held = pending; pending = undefined; held?.resolve(build()); },
        failNext(error) { failure = error; },
    };
    return source;
}

function document(uri: string, closed = false): vscode.TextDocument {
    return { uri: vscode.Uri.parse(uri), languageId: 'sysml', fileName: uri.split('/').pop(), isClosed: closed } as unknown as vscode.TextDocument;
}

const labels = (provider: ModelExplorerProvider) => provider.getChildren().map(item => item.label);

suite('Parse lifecycle — Model tree loads', () => {
    const files = { 'file:///ws/a.sysml': ['A'], 'file:///ws/b.sysml': ['B'] };

    test('A1: the latest of two overlapping loads is shown', async () => {
        const source = controllableSource(files);
        const provider = new ModelExplorerProvider(source);
        source.hold();
        const first = provider.loadDocument(document('file:///ws/a.sysml'));
        const second = provider.loadDocument(document('file:///ws/b.sysml'));
        source.release();
        await Promise.all([first, second]);
        assert.deepStrictEqual(labels(provider), ['B']);
    });

    test('A2: a cancelled load shows nothing new and is not a completed model', async () => {
        const provider = new ModelExplorerProvider(controllableSource(files));
        const cancellation = new vscode.CancellationTokenSource();
        cancellation.cancel();
        await provider.loadWorkspaceModel([], cancellation.token);
        assert.deepStrictEqual(labels(provider), []);
        assert.ok(!provider.hasWorkspaceModel());
    });

    test('A3: a closed document is not loaded', async () => {
        const source = controllableSource(files);
        const provider = new ModelExplorerProvider(source);
        await provider.loadDocument(document('file:///ws/a.sysml', true));
        assert.strictEqual(source.requests, 0);
        assert.deepStrictEqual(labels(provider), []);
    });

    test('A4: a failed load leaves no stuck state', async () => {
        const source = controllableSource(files);
        const provider = new ModelExplorerProvider(source);
        for (let i = 0; i < 3; i++) {
            source.failNext(new Error(`Failure ${i}`));
            await provider.loadDocument(document('file:///ws/a.sysml'));
        }
        await provider.loadDocument(document('file:///ws/a.sysml'));
        assert.deepStrictEqual(labels(provider), ['A']);
    });

    test('A5: loading a document leaves workspace mode, and loading the workspace enters it', async () => {
        const provider = new ModelExplorerProvider(controllableSource(files));
        await provider.loadWorkspaceModel([]);
        assert.ok(provider.isWorkspaceMode());
        assert.deepStrictEqual(labels(provider), ['A', 'B']);
        await provider.loadDocument(document('file:///ws/b.sysml'));
        assert.ok(!provider.isWorkspaceMode());
        assert.deepStrictEqual(labels(provider), ['B']);
    });
});

suite('Parse lifecycle — statistics for notifyServerParseDone', () => {
    test('B1: a document with elements reports them, so no re-parse is needed', async () => {
        const provider = new ModelExplorerProvider(controllableSource({ 'file:///ws/a.sysml': ['A', 'B'] }));
        await provider.loadDocument(document('file:///ws/a.sysml'));
        assert.strictEqual(provider.getLastStats()?.totalElements, 2);
    });

    test('B2: a document without elements reports none, so a re-parse is needed', async () => {
        const provider = new ModelExplorerProvider(controllableSource({ 'file:///ws/a.sysml': [] }));
        await provider.loadDocument(document('file:///ws/a.sysml'));
        assert.strictEqual(provider.getLastStats()?.totalElements, 0);
    });

    test('B3: clear() drops the statistics', async () => {
        const provider = new ModelExplorerProvider(controllableSource({ 'file:///ws/a.sysml': ['A'] }));
        await provider.loadDocument(document('file:///ws/a.sysml'));
        provider.clear();
        assert.strictEqual(provider.getLastStats(), undefined);
    });
});

suite('Parse lifecycle — WorkspaceModel', () => {
    /** A WorkspaceModel over these files, with a language server answering from `answer`. */
    function workspace(uris: string[], answer: (uri: string) => Promise<SysMLModelResult>) {
        let requests = 0;
        const provider = { getModel: (uri: string) => { requests++; return answer(uri); } } as unknown as LspModelProvider;
        const model = new WorkspaceModel(() => provider);
        Object.assign(model, { files: async () => uris.map(uri => vscode.Uri.parse(uri)) });
        return { model, requests: () => requests };
    }

    test('C1: concurrent loads share one request per file', async () => {
        const gate = deferred<void>();
        const { model, requests } = workspace(['file:///ws/a.sysml'], async () => { await gate.promise; return result(['A']); });
        const loads = [model.load(), model.load(), model.load()];
        gate.resolve();
        const [first, ...others] = await Promise.all(loads);
        assert.ok(others.every(index => index === first));
        assert.strictEqual(requests(), 1);
        model.dispose();
    });

    test('C2: a file the server has not parsed yet is asked for again', async () => {
        let ready = false;
        const { model, requests } = workspace(['file:///ws/a.sysml'], async () => ready ? result(['A']) : { version: -1 } as SysMLModelResult);
        await model.load();
        assert.deepStrictEqual(model.unavailable(), ['file:///ws/a.sysml']);
        ready = true;
        const index = await model.load();
        assert.strictEqual(requests(), 2);
        assert.deepStrictEqual(model.unavailable(), []);
        assert.ok(index.get('A'));
        await model.load();
        assert.strictEqual(requests(), 2, 'a complete model is kept');
        model.dispose();
    });

    test('C3: a parsed empty file is complete', async () => {
        const { model } = workspace(['file:///ws/empty.sysml'], async () => result([]));
        await model.load();
        assert.deepStrictEqual(model.unavailable(), []);
        assert.strictEqual(model.stats()?.totalElements, 0);
        model.dispose();
    });

    test('C4: a file that fails is left out, and the others\' statistics are summed', async () => {
        const { model } = workspace(['file:///ws/good1.sysml', 'file:///ws/bad.sysml', 'file:///ws/good2.sysml'], async uri => {
            if (uri.includes('bad')) throw new Error('Bad file');
            return result([uri.includes('good1') ? 'One' : 'Two']);
        });
        const index = await model.load();
        assert.ok(index.get('One') && index.get('Two'));
        assert.strictEqual(model.stats()?.totalElements, 2);
        assert.strictEqual(model.stats('file:///ws/good2.sysml')?.totalElements, 1);
        assert.strictEqual(model.stats('file:///ws/bad.sysml'), undefined);
        model.dispose();
    });
});
