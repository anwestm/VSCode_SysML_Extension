/**
 * Registers the document-style diagrams with VS Code: the diagram tree, the
 * Properties view, live updates from model changes, following the editor's
 * cursor, and reloading when settings or the user stylesheet change. The
 * commands are in commands.ts, the live diagram in liveDiagram.ts and
 * "Create View" in codeActions.ts.
 */

import * as vscode from 'vscode';
import type { LspModelProvider } from '../../providers/lspModelProvider';
import type { ModelSource } from '../../panels/modelSource';
import { GRAPH_SETTING_KEYS } from '../settings';
import { CreateViewActions } from './codeActions';
import { registerDiagramCommands } from './commands';
import { DiagramHost } from './diagramHost';
import { DiagramPanel } from './diagramPanel';
import { DiagramTreeProvider } from './diagramTree';
import { followEditor } from './liveDiagram';
import { PropertiesViewProvider } from './propertiesView';

export interface DocumentDiagrams {
    /** Call when the language server has re-parsed a model file. */
    notifyFileChanged(uri: vscode.Uri | string): void;
    /** The model the diagrams draw from, for the analysis panels to share. */
    readonly modelSource: ModelSource;
}

export function registerDocumentDiagrams(
    context: vscode.ExtensionContext,
    provider: () => LspModelProvider | undefined,
    output?: vscode.OutputChannel,
): DocumentDiagrams {
    const host = new DiagramHost(context.extensionUri, provider, output, context.workspaceState);
    const tree = new DiagramTreeProvider(host);
    const properties = new PropertiesViewProvider(host);
    let stylesheetWatcher: vscode.FileSystemWatcher | undefined;

    const refreshAll = (): void => { for (const panel of DiagramPanel.all()) void panel.refresh(true); };
    const restyleAll = (): void => { for (const panel of DiagramPanel.all()) void panel.applyStyles(); };
    const watchStylesheet = (): void => {
        stylesheetWatcher?.dispose();
        stylesheetWatcher = undefined;
        const uri = host.stylesheetUri();
        if (!uri || uri.scheme !== 'file') return;
        stylesheetWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(uri, '..'), uri.path.split('/').pop() ?? ''));
        stylesheetWatcher.onDidChange(restyleAll);
        stylesheetWatcher.onDidCreate(restyleAll);
        stylesheetWatcher.onDidDelete(restyleAll);
    };
    watchStylesheet();

    context.subscriptions.push(
        host,
        tree,
        { dispose: () => stylesheetWatcher?.dispose() },
        diagramTreeView(tree),
        properties,
        vscode.window.registerWebviewViewProvider(PropertiesViewProvider.viewId, properties),
        host.model.onDidChange(refreshAll),
        host.layouts.onDidChange(refreshAll),
        host.model.onDidChange(() => tree.refresh()),
        host.onDidChangeViewKind(() => tree.refresh()),
        followEditor(host),
        vscode.languages.registerCodeActionsProvider(
            [{ language: 'sysml' }, { language: 'kerml' }],
            new CreateViewActions(host),
            { providedCodeActionKinds: [vscode.CodeActionKind.Refactor] },
        ),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('sysml.diagrams.stylesheet')) watchStylesheet();
            if (event.affectsConfiguration('sysml.diagrams.theme') || event.affectsConfiguration('sysml.diagrams.stylesheet')) restyleAll();
            if (GRAPH_SETTING_KEYS.some(key => event.affectsConfiguration(`sysml.diagrams.${key}`))) refreshAll();
        }),
        vscode.window.onDidChangeActiveColorTheme(() => { if (host.settings().theme === 'auto') restyleAll(); }),
        vscode.workspace.onDidSaveTextDocument(document => {
            const sheet = host.stylesheetUri();
            if (sheet && document.uri.toString() === sheet.toString()) restyleAll();
        }),

        ...registerDiagramCommands(host, tree, restyleAll),
    );

    return {
        notifyFileChanged: uri => host.model.notifyFileChanged(uri),
        modelSource: {
            files: token => host.model.files(token), index: () => host.model.load(), onDidChange: host.model.onDidChange,
            stats: uri => host.model.stats(uri), unavailable: () => host.model.unavailable(),
            styles: () => host.styles(),
        },
    };
}

/** The Diagrams view, which selects the view of the active diagram tab. */
function diagramTreeView(tree: DiagramTreeProvider): vscode.Disposable {
    const view = vscode.window.createTreeView('sysmlDiagrams', { treeDataProvider: tree, showCollapseAll: true });
    const select = async (viewId: string | undefined): Promise<void> => {
        if (!viewId || !view.visible) return;
        const node = await tree.nodeFor(viewId);
        if (node && view.selection[0] !== node) await view.reveal(node, { select: true, focus: false, expand: false }).then(undefined, () => undefined);
    };
    return vscode.Disposable.from(
        view,
        DiagramPanel.onDidChangeShownView(viewId => void select(viewId)),
        view.onDidChangeVisibility(() => void select(DiagramPanel.activePanel?.viewId)),
    );
}
