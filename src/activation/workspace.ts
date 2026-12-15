/**
 * The workspace model's lifecycle: loading every model file into the Model
 * tree (once per change), parsing the active editor, and reacting to editors,
 * documents, settings and the file system.
 */
import * as vscode from 'vscode';
import { isModelDocument } from '../modelLanguage';
import { ModelDashboardPanel } from '../panels/modelDashboardPanel';
import { findWorkspaceModelFiles } from '../providers/workspaceFiles';
import { checkCancelled, checkFileBudgets, withModelProgress } from '../resourceLimits';
import {
    clearMetricsKey,
    deleteCachedMetrics,
    getCachedMetrics,
    getLastMetricsArgs,
    hideModelMetrics,
    hideParseProgress,
    showMetricsLoading,
    updateModelMetrics,
} from '../statusBar';
import { activeModelEditor, parseSysMLDocument as parse, type SysMLContext } from './sysmlContext';

/** Loading the workspace model into the Model tree. */
export interface WorkspaceLoader {
    /** Load it, unless it is loaded and unchanged (`force`: load it again). */
    load(force?: boolean): Promise<void>;
    /** It changed: the next `load` loads it again. */
    invalidate(): void;
}

export function createWorkspaceLoader(sysml: SysMLContext): WorkspaceLoader {
    const { outputChannel, lspModelProvider, modelExplorerProvider } = sysml;

    /**
     * Scan the workspace for all .sysml files and:
     * 1. Load the workspace-wide model into the Model Explorer.
     * 2. If a SysML file is currently active, reveal its elements.
     *
     * The LSP server already pre-parses workspace files in onInitialized,
     * so we don't need to open each file here (which would trigger O(n²)
     * didOpen/validateDocument calls on the server).
     */
    let workspaceLoading: Promise<void> | undefined;
    let workspaceRevision = 0;
    let loadedWorkspaceRevision = -1;
    function invalidateWorkspaceModel(): void {
        workspaceRevision++;
    }
    function loadWorkspaceSysMLFiles(force = false): Promise<void> {
        const preload = vscode.workspace.getConfiguration('sysml.workspace')
            .get<string>('preloadOnOpen', 'always');
        if (!force && (preload === 'never'
            || (preload === 'workspaceOnly' && !vscode.workspace.workspaceFile))) {
            return Promise.resolve();
        }
        if (force) {
            invalidateWorkspaceModel();
        }
        if (workspaceLoading) return workspaceLoading;
        if (loadedWorkspaceRevision === workspaceRevision && modelExplorerProvider.hasWorkspaceModel()) {
            return Promise.resolve();
        }
        const revision = workspaceRevision;
        workspaceLoading = withModelProgress('Loading SysML workspace', async (progress, token) => {
        const files = await findWorkspaceModelFiles(token);
        if (force) files.forEach(uri => lspModelProvider.invalidateCache(uri.toString()));
        if (files.length === 0) {
            modelExplorerProvider.clear();
            hideModelMetrics();
            void vscode.commands.executeCommand('setContext', 'sysml.modelLoaded', false);
            return;
        }
        await checkFileBudgets(files, token);

        outputChannel.appendLine(`[workspace] Found ${files.length} SysML files`);
        vscode.commands.executeCommand('setContext', 'sysml.modelLoaded', true);

        // Show loading indicator during the workspace model fetch
        showMetricsLoading(`${files.length} workspace files`);

        // Load the workspace-wide model so every file is visible
        outputChannel.appendLine('[workspace] Loading workspace model');
        progress.report({ message: `${files.length} model files` });
        await modelExplorerProvider.loadWorkspaceModel(files, token);
        while (modelExplorerProvider.hasUnavailableWorkspaceFiles()) {
            checkCancelled(token);
            await new Promise<void>(resolve => {
                const timer = setTimeout(() => { subscription.dispose(); resolve(); }, 500);
                const subscription = token.onCancellationRequested(() => {
                    clearTimeout(timer);
                    subscription.dispose();
                    resolve();
                });
            });
            checkCancelled(token);
            await modelExplorerProvider.loadWorkspaceModel(files, token);
        }
        checkCancelled(token);
        if (modelExplorerProvider.hasWorkspaceModel()) loadedWorkspaceRevision = revision;

        // Update the status bar with workspace-wide metrics.
        // Use the active SysML editor URI when available, otherwise
        // pass undefined so the status bar still shows aggregated stats
        // even when no SysML file is focused.
        const wsStats = modelExplorerProvider.getLastStats();
        const editor = activeModelEditor();
        if (wsStats) {
            updateModelMetrics(wsStats, editor?.document.uri);
        }
        if (editor) {
            await modelExplorerProvider.revealActiveDocument(editor.document.uri);
        }
        }).catch(error => {
            if (!(error instanceof vscode.CancellationError)) {
                void vscode.window.showErrorMessage(`SysML workspace: ${String(error)}`);
            }
        }).finally(() => { workspaceLoading = undefined; });
        return workspaceLoading;
    }

    return { load: loadWorkspaceSysMLFiles, invalidate: invalidateWorkspaceModel };
}

/** Parse the active editor (retrying while a restored session settles), and follow editors, documents and files. */
export function registerWorkspaceEvents(sysml: SysMLContext, workspace: WorkspaceLoader): void {
    const { extension: context, outputChannel, lspModelProvider, modelExplorerProvider, parseOrchestrator } = sysml;
    const { load: loadWorkspaceSysMLFiles, invalidate: invalidateWorkspaceModel } = workspace;
    const parseSysMLDocument = (document: vscode.TextDocument) => parse(sysml, document);

    // Try to parse any already-open SysML file.  When VS Code restores a
    // session, activeTextEditor may still be undefined at the time activate()
    // runs, and onDidChangeActiveTextEditor won't fire because there's no
    // *change*.  We therefore retry with increasing delays.
    function tryParseActiveEditor(): boolean {
        const editor = activeModelEditor();
        if (editor) {
            outputChannel.appendLine(`Parsing active SysML editor: ${editor.document.fileName}`);
            vscode.commands.executeCommand('setContext', 'sysml.modelLoaded', true);
            showMetricsLoading(editor.document);
            parseSysMLDocument(editor.document);
            return true;
        }
        return false;
    }

    const activeEditor = vscode.window.activeTextEditor;
    outputChannel.appendLine(`Active editor on activation: ${activeEditor ? activeEditor.document.fileName : 'none'}`);
    outputChannel.appendLine(`Language ID: ${activeEditor?.document.languageId ?? 'N/A'}`);
    if (!tryParseActiveEditor()) {
        // Editor not ready yet — retry a few times with increasing delays
        const retryDelays = [100, 500, 1500];
        let retryIndex = 0;
        const retryTimer = globalThis.setInterval(() => {
            if (tryParseActiveEditor() || retryIndex >= retryDelays.length) {
                globalThis.clearInterval(retryTimer);
                if (retryIndex >= retryDelays.length) {
                    outputChannel.appendLine('No active SysML editor found after retries');
                }
                return;
            }
            retryIndex++;
        }, retryDelays[Math.min(retryIndex, retryDelays.length - 1)]);
    }

    if (vscode.workspace.workspaceFolders?.length) {
        const startupTimer = setTimeout(() => {
            if (!modelExplorerProvider.hasWorkspaceModel()) void loadWorkspaceSysMLFiles();
        }, 3000);
        context.subscriptions.push(new vscode.Disposable(() => clearTimeout(startupTimer)));
    }

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor && isModelDocument(editor.document)) {
                vscode.commands.executeCommand('setContext', 'sysml.modelLoaded', true);

                // Show status bar immediately — use cached metrics if
                // available, otherwise show a "loading" placeholder.
                const cachedStats = getCachedMetrics(editor.document.uri.toString());
                if (cachedStats) {
                    updateModelMetrics(cachedStats, editor.document.uri);
                } else {
                    showMetricsLoading(editor.document);
                }

                parseSysMLDocument(editor.document);
            } else {
                // Switched away from SysML — hide metrics immediately
                hideModelMetrics();

                if (vscode.workspace.workspaceFolders?.length) {
                    loadWorkspaceSysMLFiles();
                }
            }
        })
    );

    // Cancel active parse when a document is closed mid-flight
    // Also clear Model Explorer if no SysML files remain open
    context.subscriptions.push(
        vscode.workspace.onDidCloseTextDocument(document => {
            if (isModelDocument(document)) {
                lspModelProvider.invalidateCache(document.uri.toString());
                // Evict from per-file metrics cache
                deleteCachedMetrics(document.uri.toString());

                // Cancel any pending/in-flight parse for this document
                outputChannel.appendLine(`onDidCloseTextDocument: cancelling parse for ${document.fileName.split('/').pop()}`);
                parseOrchestrator.cancelAll();

                // Clear the "Parsing …" status bar immediately — the
                // server may never send sysml/status end for a closed file.
                hideParseProgress();

                // Check if any SysML files remain open
                const remainingSysmlEditors = vscode.window.visibleTextEditors.filter(
                    e => isModelDocument(e.document) && !e.document.isClosed && e.document !== document
                );
                if (remainingSysmlEditors.length === 0) {
                    // Hide the metrics status bar — no SysML file is active
                    hideModelMetrics();

                    // Show the workspace-wide model if a .code-workspace is
                    // open, otherwise clear both explorers.
                    if (vscode.workspace.workspaceFolders?.length) {
                        outputChannel.appendLine('onDidCloseTextDocument: no SysML files open, showing workspace model');
                        loadWorkspaceSysMLFiles();
                    } else {
                        outputChannel.appendLine('onDidCloseTextDocument: no SysML files open, clearing explorers');
                        modelExplorerProvider.clear();
                        vscode.commands.executeCommand('setContext', 'sysml.modelLoaded', false);
                    }
                }
            }
        })
    );

    // ── Consolidated file-change notification ──
    // A single save can trigger onDidChangeTextDocument + onDidSaveTextDocument
    // + fileSystemWatcher.onDidChange — up to 3 redundant panel refreshes.
    // This debounced helper coalesces them into one notification per URI.
    const pendingFileNotifications = new Map<string, ReturnType<typeof setTimeout>>();
    const pendingFileLogs = new Map<string, string>();
    context.subscriptions.push(new vscode.Disposable(() => {
        for (const timer of pendingFileNotifications.values()) clearTimeout(timer);
        pendingFileNotifications.clear();
        pendingFileLogs.clear();
    }));
    function scheduleFileNotification(uri: vscode.Uri, change?: string): void {
        const key = uri.toString();
        if (change) pendingFileLogs.set(key, change);
        const existing = pendingFileNotifications.get(key);
        if (existing) clearTimeout(existing);
        pendingFileNotifications.set(key, setTimeout(() => {
            pendingFileNotifications.delete(key);
            const change = pendingFileLogs.get(key);
            pendingFileLogs.delete(key);
            if (change) outputChannel.appendLine(`SysML file ${change}: ${uri.fsPath}`);
            ModelDashboardPanel.currentPanel?.notifyFileChanged(uri);
        }, 300));
    }

    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument(document => {
            if (isModelDocument(document)) {
                lspModelProvider.invalidateCache(document.uri.toString());
                if (vscode.window.activeTextEditor?.document.uri.toString() === document.uri.toString()) {
                    parseSysMLDocument(document);
                }
            }
        }),
        vscode.workspace.onDidChangeWorkspaceFolders(() => invalidateWorkspaceModel()),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('sysml.workspace')
                || event.affectsConfiguration('sysml.scan')
                || event.affectsConfiguration('sysml.modelLoading')
                || event.affectsConfiguration('sysml.library')) invalidateWorkspaceModel();
        }),
        vscode.workspace.onDidChangeTextDocument(event => {
            if (isModelDocument(event.document) && event.contentChanges.length > 0) {
                invalidateWorkspaceModel();
                // Re-parse for the model explorer and diagrams only.
                // Language features are handled by the LSP server.
                parseSysMLDocument(event.document);

                // Schedule a debounced panel notification
                scheduleFileNotification(event.document.uri);
            }
        })
    );

    // React to diagnostic changes (e.g. LSP validation results) so
    // the status bar icon/colour updates without needing a re-parse.
    context.subscriptions.push(
        vscode.languages.onDidChangeDiagnostics(event => {
            const lastArgs = getLastMetricsArgs();
            if (!lastArgs || !lastArgs.uri) return;
            const uri = lastArgs.uri;
            const affected = event.uris.some(u => u.toString() === uri.toString());
            if (affected) {
                // Clear the dedup key so updateModelMetrics re-evaluates
                clearMetricsKey();
                updateModelMetrics(lastArgs.stats, lastArgs.uri);
            }
        })
    );

    // On save — coalesced via scheduleFileNotification
    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument(document => {
            if (isModelDocument(document)) {
                scheduleFileNotification(document.uri);
            }
        })
    );

    // Watch for file system changes to SysML files — all events
    // feed into the same debounced notification helper.
    const fileSystemWatcher = vscode.workspace.createFileSystemWatcher('**/*.{sysml,kerml}');

    context.subscriptions.push(fileSystemWatcher);

    context.subscriptions.push(
        fileSystemWatcher.onDidChange(uri => {
            lspModelProvider.invalidateCache(uri.toString());
            invalidateWorkspaceModel();
            scheduleFileNotification(uri, 'changed');
        })
    );

    context.subscriptions.push(
        fileSystemWatcher.onDidCreate(uri => {
            lspModelProvider.invalidateCache(uri.toString());
            invalidateWorkspaceModel();
            scheduleFileNotification(uri, 'created');
        })
    );

    context.subscriptions.push(
        fileSystemWatcher.onDidDelete(uri => {
            lspModelProvider.invalidateCache(uri.toString());
            invalidateWorkspaceModel();
            scheduleFileNotification(uri, 'deleted');
        })
    );
}
