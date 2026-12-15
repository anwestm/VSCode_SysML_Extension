/**
 * The Model tree: the model the diagrams use (`ModelSource`, every model file
 * of the workspace merged into one `ModelIndex`), as one model or by file, or
 * the elements one document declares. A package declared in several files is
 * one element; no element is looked up by name here.
 */
import * as vscode from 'vscode';
import type { ModelIndex } from '../diagram/model/modelIndex';
import { log } from '../log';
import type { ModelSource } from '../panels/modelSource';
import type { ModelStats } from '../statusBar';
import { FileTreeItem, ModelTreeItem } from './modelTreeItem';

export { FileTreeItem, ModelTreeItem, PropertyTreeItem, RelationshipTreeItem } from './modelTreeItem';

export class ModelExplorerProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<vscode.TreeItem | undefined | null | void>();
    readonly onDidChangeTreeData = this.changed.event;
    private readonly subscription: vscode.Disposable;

    /** The model shown, from the last load. */
    private index: ModelIndex | undefined;
    /** The model's files, from the last load. */
    private files: vscode.Uri[] = [];
    /** Showing the whole model (workspace mode), else the document `documentUri`. */
    private workspaceMode = false;
    private documentUri: string | undefined;
    private loaded = false;
    private generation = 0;

    private treeView?: vscode.TreeView<vscode.TreeItem>;
    /** The root items showing each file's elements, for `revealActiveDocument`. */
    private uriToRootItems = new Map<string, vscode.TreeItem[]>();
    /** Workspace view mode: 'byFile' groups by file, 'bySemantic' shows one model. */
    private viewMode: 'byFile' | 'bySemantic' = 'bySemantic';

    constructor(private readonly source: ModelSource) {
        // The model changed (a file was re-parsed): show it again.
        this.subscription = source.onDidChange(() => {
            if (this.workspaceMode || this.documentUri) void this.load();
        });
    }

    dispose(): void {
        this.subscription.dispose();
        this.changed.dispose();
    }

    /** Wire the TreeView so we can call reveal() programmatically. */
    setTreeView(treeView: vscode.TreeView<vscode.TreeItem>): void {
        this.treeView = treeView;
    }

    /** Whether the explorer is showing the workspace-wide model. */
    isWorkspaceMode(): boolean {
        return this.workspaceMode;
    }

    /** Whether a workspace load completed, with every file parsed, and its tree is still displayed. */
    hasWorkspaceModel(): boolean {
        return this.workspaceMode && this.loaded && !this.hasUnavailableWorkspaceFiles();
    }

    /** Whether the language server had not parsed some files yet at the last load. */
    hasUnavailableWorkspaceFiles(): boolean {
        return this.workspaceMode && (this.source.unavailable?.().length ?? 0) > 0;
    }

    /** The model's files, from the last load. */
    getWorkspaceFileUris(): vscode.Uri[] {
        return this.files;
    }

    /** Root items only: enough for reveal(). */
    getParent(): vscode.TreeItem | undefined {
        return undefined;
    }

    /** Reveal and expand the root items showing what the document declares. */
    async revealActiveDocument(docUri: vscode.Uri): Promise<void> {
        if (!this.treeView) return;
        for (const item of new Set(this.uriToRootItems.get(docUri.toString()) ?? [])) {
            try {
                await this.treeView.reveal(item, { select: true, focus: false, expand: true });
            } catch {
                // Not rendered yet.
            }
        }
    }

    getWorkspaceViewMode(): 'byFile' | 'bySemantic' {
        return this.viewMode;
    }

    toggleWorkspaceViewMode(): void {
        this.setWorkspaceViewMode(this.viewMode === 'byFile' ? 'bySemantic' : 'byFile');
    }

    setWorkspaceViewMode(mode: 'byFile' | 'bySemantic'): void {
        this.viewMode = mode;
        void vscode.commands.executeCommand('setContext', 'sysml.workspaceViewMode', this.viewMode);
        this.changed.fire();
    }

    /** The language server's statistics of what is shown: the whole model, or the document. */
    getLastStats(): ModelStats | undefined {
        if (!this.workspaceMode && !this.documentUri) return undefined;
        return this.source.stats?.(this.workspaceMode ? undefined : this.documentUri);
    }

    refresh(): void {
        if (this.workspaceMode || this.documentUri) void this.load();
        this.changed.fire();
    }

    /** Show nothing. */
    clear(): void {
        this.generation++;
        this.index = undefined;
        this.files = [];
        this.loaded = false;
        this.workspaceMode = false;
        this.documentUri = undefined;
        this.changed.fire();
    }

    /** Show the whole model. `files` are the files found; the model source decides which it holds. */
    async loadWorkspaceModel(files: vscode.Uri[], cancellationToken?: vscode.CancellationToken): Promise<void> {
        this.workspaceMode = true;
        this.documentUri = undefined;
        log(`ModelExplorer: loading workspace model (${files.length} files)`);
        await this.load(cancellationToken);
    }

    /** Show what one document declares (no workspace folder). */
    async loadDocument(document: vscode.TextDocument, cancellationToken?: vscode.CancellationToken): Promise<void> {
        if (document.isClosed) return;
        this.workspaceMode = false;
        this.documentUri = document.uri.toString();
        await this.load(cancellationToken);
    }

    private async load(cancellationToken?: vscode.CancellationToken): Promise<void> {
        const generation = ++this.generation;
        this.loaded = false;
        try {
            const [index, files] = await Promise.all([this.source.index(), this.source.files(cancellationToken)]);
            if (generation !== this.generation || cancellationToken?.isCancellationRequested) return;
            this.index = index;
            this.files = files;
            this.loaded = true;
            this.changed.fire();
        } catch (error) {
            if (generation !== this.generation) return;
            log(`ModelExplorer: model unavailable: ${String(error)}`);
        }
    }

    getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
        const index = this.index;
        if (!index) return [];
        if (!element) return this.roots(index);
        if (element instanceof FileTreeItem) {
            const uri = element.fileUri.toString();
            return index.roots.filter(root => index.isDeclaredIn(root.id, uri)).map(root => new ModelTreeItem(root, index, uri));
        }
        if (element instanceof ModelTreeItem) return element.children(index);
        return [];
    }

    /** The root items, and which show each file's elements. */
    private roots(index: ModelIndex): vscode.TreeItem[] {
        this.uriToRootItems.clear();
        const declaredIn = (uri: string) => index.roots.filter(root => index.isDeclaredIn(root.id, uri));
        if (!this.workspaceMode) {
            if (!this.documentUri) return [];
            const items = declaredIn(this.documentUri).map(root => new ModelTreeItem(root, index, this.documentUri));
            this.uriToRootItems.set(this.documentUri, items);
            return items;
        }
        if (this.viewMode === 'byFile') {
            return this.files.flatMap(uri => {
                const count = declaredIn(uri.toString()).length;
                if (!count) return [];
                const item = new FileTreeItem(uri, count);
                this.uriToRootItems.set(uri.toString(), [item]);
                return [item];
            });
        }
        const items = index.roots.map(root => new ModelTreeItem(root, index));
        for (const uri of this.files) {
            const shown = items.filter(item => index.isDeclaredIn(item.element.id, uri.toString()));
            if (shown.length) this.uriToRootItems.set(uri.toString(), shown);
        }
        return items;
    }
}
