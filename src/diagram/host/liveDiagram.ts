/**
 * Following the editor's cursor in the open diagrams: the panel that follows
 * the cursor (DiagramPanel `following`) shows the cursor's diagram; opening
 * it on the element at the cursor, and turning following on and off.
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
 * diagrams that show it (or the nearest owner they show). The panel that
 * follows the cursor also changes to the element's diagram (decomposition.ts
 * `liveViewFor`), and goes to it as soon as following is turned on.
 */
export function followEditor(host: DiagramHost): vscode.Disposable {
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** The model editor the cursor was last in: a diagram panel has the focus when following is turned on. */
    let lastEditor: vscode.TextEditor | undefined;
    const sync = async (editor: vscode.TextEditor | undefined, started = false): Promise<void> => {
        if (!editor || !isModelDocument(editor.document)) return;
        lastEditor = editor;
        const panels = DiagramPanel.all();
        if (!panels.length) return;
        const live = DiagramPanel.followingPanel;
        let index = panels.find(panel => panel.model)?.model;
        if (live) {
            try { index = await host.model.load(); } catch { /* keep the last rendered model */ }
        }
        const element = index?.elementAt(editor.document.uri.toString(), editor.selection.active);
        if (!index || !element) return;
        const ids = ownerChain(index, element);
        for (const panel of panels) if (panel !== live) panel.reveal(ids);
        if (!live) return;
        // A click in a diagram moved the cursor: select, but stay on the view clicked in (not when following was just turned on).
        const clicked = !started && DiagramPanel.cursorMovedByDiagram(editor.document.uri.toString(), editor.selection.active);
        const view = clicked ? undefined : liveViewFor(index, element);
        if (view) live.follow(view.id, ids);
        else live.reveal(ids);
    };
    const schedule = (editor: vscode.TextEditor | undefined, started = false): void => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { timer = undefined; void sync(editor, started); }, 150);
    };
    /** The model editor to follow when following is turned on: the active one, else the last one still shown. */
    const editorToFollow = (): vscode.TextEditor | undefined => {
        const active = vscode.window.activeTextEditor;
        if (active && isModelDocument(active.document)) return active;
        const visible = vscode.window.visibleTextEditors.filter(editor => isModelDocument(editor.document));
        return visible.find(editor => editor.document === lastEditor?.document) ?? visible[0];
    };
    const subscriptions = [
        vscode.window.onDidChangeTextEditorSelection(event => schedule(event.textEditor)),
        vscode.window.onDidChangeActiveTextEditor(editor => schedule(editor)),
        // No model editor shown: the panel stays where it is until the cursor enters a model.
        DiagramPanel.onDidStartFollowing(() => schedule(editorToFollow(), true)),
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
 * Show the panel that follows the cursor (a new one beside the editor if none
 * follows), on the diagram of the element at the cursor; else of the file's
 * first package, else of the first view.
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
    DiagramPanel.openFollowing(host, view.id, element ? ownerChain(index, element) : undefined);
}

/** Turn following the cursor on or off in the active diagram panel; without one, open the panel that follows. */
export async function toggleFollowing(host: DiagramHost): Promise<void> {
    const panel = DiagramPanel.activePanel;
    if (panel) panel.setFollowing(!panel.following);
    else await openLive(host);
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
