/**
 * The live diagram: following the editor's cursor in the open diagrams, and
 * opening the live diagram on the element at the cursor.
 */

import * as vscode from 'vscode';
import { isModelDocument } from '../../modelLanguage';
import type { ModelElement, ModelIndex } from '../model/modelIndex';
import { liveViewFor } from '../views/decomposition';
import { declaredViews } from '../views/viewSpec';
import type { DiagramHost } from './diagramHost';
import { DiagramPanel } from './diagramPanel';

/**
 * Following the editor: the element at the cursor is selected in the open
 * diagrams that show it (or the nearest owner they show). The live diagram
 * also changes to the element's diagram (decomposition.ts `liveViewFor`).
 */
export function followEditor(host: DiagramHost): vscode.Disposable {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = async (editor: vscode.TextEditor | undefined): Promise<void> => {
        if (!editor || !isModelDocument(editor.document)) return;
        const panels = DiagramPanel.all();
        if (!panels.length) return;
        const live = DiagramPanel.livePanel;
        let index = panels.find(panel => panel.model)?.model;
        if (live) {
            try { index = await host.model.load(); } catch { /* keep the last rendered model */ }
        }
        const element = index?.elementAt(editor.document.uri.toString(), editor.selection.active);
        if (!index || !element) return;
        const ids = ownerChain(index, element);
        for (const panel of panels) if (panel !== live) panel.reveal(ids);
        if (!live) return;
        // A click in a diagram moved the cursor: select, but stay on the view clicked in.
        const clicked = DiagramPanel.cursorMovedByDiagram(editor.document.uri.toString(), editor.selection.active);
        const view = clicked ? undefined : liveViewFor(index, element);
        if (view) live.follow(view.id, ids);
        else live.reveal(ids);
    };
    const schedule = (editor: vscode.TextEditor | undefined): void => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { timer = undefined; void sync(editor); }, 150);
    };
    const subscriptions = [
        vscode.window.onDidChangeTextEditorSelection(event => schedule(event.textEditor)),
        vscode.window.onDidChangeActiveTextEditor(schedule),
    ];
    return { dispose: () => { if (timer) clearTimeout(timer); subscriptions.forEach(s => s.dispose()); } };
}

/** The element and its owners, innermost first: what a diagram selects, the first it shows. */
export function ownerChain(index: ModelIndex, element: ModelElement): string[] {
    const ids: string[] = [];
    for (let current: ModelElement | undefined = element; current; current = index.owner(current)) ids.push(current.id);
    return ids;
}

/**
 * Open the live diagram beside the editor, on the diagram of the element at
 * the cursor; else of the file's first package, else of the first view.
 */
export async function openLive(host: DiagramHost): Promise<void> {
    const index = await loadIndex(host);
    if (!index) return;
    const editor = vscode.window.activeTextEditor;
    const uri = editor && isModelDocument(editor.document) ? editor.document.uri.toString() : undefined;
    const element = editor && uri ? index.elementAt(uri, editor.selection.active) : undefined;
    const fileRoot = uri ? index.roots.find(root => index.isDeclaredIn(root.id, uri)) : undefined;
    const view = liveViewFor(index, element) ?? liveViewFor(index, fileRoot) ?? declaredViews(index)[0];
    if (!view) {
        vscode.window.showInformationMessage('No diagram to show: the model has no package, part, action, state or view yet.');
        return;
    }
    DiagramPanel.openLive(host, view.id, element ? ownerChain(index, element) : undefined);
}

/** The model the diagrams draw, or undefined after telling the user why it could not be loaded. */
export async function loadIndex(host: DiagramHost): Promise<ModelIndex | undefined> {
    try {
        return await host.model.load();
    } catch (error) {
        vscode.window.showErrorMessage(`Could not load the SysML model: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
    }
}
