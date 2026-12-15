/**
 * "Create View": a code action on the element under the cursor, and the
 * command that inserts a view usage for an element and opens it once the
 * language server has parsed it.
 */

import * as vscode from 'vscode';
import { isModelDocument } from '../../modelLanguage';
import type { ModelElement, ModelIndex } from '../model/modelIndex';
import { defaultViewName, newViewEdit, viewKindsFor } from '../views/viewAuthoring';
import type { CatalogNode } from '../views/viewCatalog';
import { declaredViews, defaultViewKind, VIEW_KIND_TITLES } from '../views/viewSpec';
import type { DiagramHost } from './diagramHost';
import { DiagramPanel } from './diagramPanel';
import { loadIndex } from './liveDiagram';

/** "Create View" from a code action: the element under the cursor. */
export interface CreateViewTarget {
    readonly uri: string;
    readonly elementId: string;
}

/** The element a view would be made for: the innermost one at the position with a standard view, or a package. */
function viewTargetAt(index: ModelIndex, uri: string, position: vscode.Position): ModelElement | undefined {
    for (let element = index.elementAt(uri, position); element; element = index.owner(element)) {
        if (defaultViewKind(element) && element.kind !== 'view') return element;
    }
    return undefined;
}

export class CreateViewActions implements vscode.CodeActionProvider {
    constructor(private readonly host: DiagramHost) {}

    async provideCodeActions(document: vscode.TextDocument, range: vscode.Range): Promise<vscode.CodeAction[]> {
        let index: ModelIndex;
        try {
            index = await this.host.model.load();
        } catch {
            return [];
        }
        const element = viewTargetAt(index, document.uri.toString(), range.start);
        if (!element) return [];
        const kind = defaultViewKind(element);
        const action = new vscode.CodeAction(
            `Create ${kind ? VIEW_KIND_TITLES[kind] : 'view'} of '${element.name || element.displayName}'`,
            vscode.CodeActionKind.Refactor,
        );
        const target: CreateViewTarget = { uri: document.uri.toString(), elementId: element.id };
        action.command = { command: 'sysml.diagrams.createView', title: action.title, arguments: [target] };
        return [action];
    }
}

/**
 * Insert a view usage for an element (from a code action, the diagram tree,
 * or the cursor), then open it once the language server has parsed it.
 */
export async function createView(host: DiagramHost, target?: CatalogNode | CreateViewTarget): Promise<void> {
    const index = await loadIndex(host);
    if (!index) return;
    let element: ModelElement | undefined;
    if (target && 'elementId' in target && target.elementId) {
        element = index.get(target.elementId);
    } else {
        const editor = vscode.window.activeTextEditor;
        if (editor && isModelDocument(editor.document)) element = viewTargetAt(index, editor.document.uri.toString(), editor.selection.active);
    }
    if (!element?.uri) {
        vscode.window.showInformationMessage('Place the cursor on a package, part, action or state to create a view of it.');
        return;
    }
    const kinds = viewKindsFor(element);
    const kindPick = await vscode.window.showQuickPick(
        kinds.map((viewKind, i) => ({ label: VIEW_KIND_TITLES[viewKind], description: i === 0 ? 'standard view' : undefined, viewKind })),
        { placeHolder: `Kind of view of '${element.name || element.displayName}'` },
    );
    if (!kindPick) return;
    const name = await vscode.window.showInputBox({
        prompt: 'Name of the view',
        value: defaultViewName(element, kindPick.viewKind),
        validateInput: value => value.trim() ? undefined : 'Enter a name',
    });
    if (!name) return;
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(element.uri));
    const editorOptions = vscode.window.visibleTextEditors.find(editor => editor.document === document)?.options;
    const indentUnit = editorOptions?.insertSpaces === false ? '\t' : ' '.repeat(Number(editorOptions?.tabSize) || 4);
    const insertion = newViewEdit(index, element, {
        kind: kindPick.viewKind, name, indentUnit,
        lineText: line => line < document.lineCount ? document.lineAt(line).text : '',
        eol: document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n',
    });
    if (!insertion) return;
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(insertion.line, insertion.character), insertion.text);
    if (!await vscode.workspace.applyEdit(edit)) return;
    const editor = await vscode.window.showTextDocument(document);
    const viewLine = insertion.line + 2;
    editor.revealRange(new vscode.Range(viewLine, 0, viewLine + 2, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    // Open the new view as soon as the model has it.
    const opened = await waitForView(host, name.trim(), document.uri.toString(), 10_000);
    if (opened) DiagramPanel.open(host, opened, vscode.ViewColumn.Beside);
}

function waitForView(host: DiagramHost, name: string, uri: string, timeoutMs: number): Promise<string | undefined> {
    return new Promise(resolve => {
        const find = async (): Promise<string | undefined> => {
            try {
                const index = await host.model.load();
                return declaredViews(index).find(view => view.name === name && index.get(view.elementId)?.uri === uri)?.id;
            } catch {
                return undefined;
            }
        };
        const timer = setTimeout(() => { subscription.dispose(); resolve(undefined); }, timeoutMs);
        const subscription = host.model.onDidChange(async () => {
            const id = await find();
            if (!id) return;
            clearTimeout(timer);
            subscription.dispose();
            resolve(id);
        });
    });
}
