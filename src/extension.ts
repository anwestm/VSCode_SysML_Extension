import * as vscode from 'vscode';
import { createWorkspaceLoader, registerWorkspaceEvents } from './activation/workspace';
import { registerEditorCommands } from './activation/commands';
import { registerModelExplorerCommands } from './activation/explorer';
import { registerPanels } from './activation/panels';
import { activeModelEditor, type SysMLContext } from './activation/sysmlContext';
import { enabledOriginal, warnAboutOriginal } from './originalExtension';
import { ModelExplorerProvider } from './explorer/modelExplorerProvider';
import { getLanguageClient, startLanguageClient, stopLanguageClient } from './lsp/client';
import { registerMarkdownPreview } from './markdown/markdownPreview';
import { isModelDocument } from './modelLanguage';
import { ModelDashboardPanel } from './panels/modelDashboardPanel';
import { ParseOrchestrator } from './parseOrchestrator';
import { LspModelProvider } from './providers/lspModelProvider';
import { findWorkspaceModelFiles } from './providers/workspaceFiles';
import {
    disposeStatusBar,
    hideParseProgress,
    setServerStats as setStatusBarServerStats,
    showParseProgress,
    updateModelMetrics,
} from './statusBar';
import { initLog } from './log';
import { initializeTelemetry, telemetry } from './telemetry';
import { registerIssueReport } from './telemetry/reportIssue';
import { registerDocumentDiagrams } from './diagram/host/register';

/** What the extension's parts share, once SysML support has started (`initializeSysML`). */
let sysml: SysMLContext | undefined;

/**
 * Called when the LSP server signals that it has finished parsing a
 * file (`sysml/status` → `end`).  Re-triggers `parseSysMLDocument`
 * so the Model Explorer and Visualization panels pick up the newly
 * available model data — prevents the "0 elements" problem on cold
 * start when the DFA warm-up delays initial parsing.
 */
export function notifyServerParseDone(uri?: string): void {
    if (uri) sysml?.lspModelProvider.invalidateCache(uri);
    sysml?.parseOrchestrator.notifyServerParseDone(uri);
}

/**
 * Register the SysML MCP (Model Context Protocol) stdio server.
 *
 * Desktop-only: spawns the bundled Node `mcpServer.js` so Copilot /
 * agent mode can discover SysML tools. Uses only `vscode` APIs (no
 * Node `fs`/`path`) so the extension bundle stays web-compatible.
 */
async function registerMcpServer(
    context: vscode.ExtensionContext,
): Promise<void> {
    const mcpServerUri = vscode.Uri.joinPath(
        context.extensionUri,
        'node_modules', 'sysml-v2-lsp', 'dist', 'server', 'mcpServer.js',
    );

    try {
        await vscode.workspace.fs.stat(mcpServerUri);
    } catch {
        sysml?.outputChannel.appendLine(`Warning: MCP server not found at ${mcpServerUri.fsPath}`);
        return;
    }

    // The MCP API arrived in VS Code 1.101; the extension supports 1.91, where
    // everything else works and the MCP server is simply not offered.
    const mcp = mcpApi();
    if (!mcp) {
        sysml?.outputChannel.appendLine('MCP server not registered: this VS Code has no MCP server API (1.101 or later).');
        return;
    }
    const emitter = new vscode.EventEmitter<void>();
    context.subscriptions.push(emitter);
    context.subscriptions.push(
        mcp.lm.registerMcpServerDefinitionProvider('sysml-v2-mcp', {
            onDidChangeMcpServerDefinitions: emitter.event,
            provideMcpServerDefinitions: async () => [
                new mcp.McpStdioServerDefinition(
                    'SysML v2 Model Context',
                    'node',
                    [mcpServerUri.fsPath],
                    { SYSML_MCP_COPILOT_MODE: '1' },
                ),
            ],
        }),
    );
    sysml?.outputChannel.appendLine(`MCP server registered: ${mcpServerUri.fsPath}`);
}

/** The parts of the VS Code 1.101 MCP API this extension uses (not in the 1.91 typings). */
interface McpApi {
    readonly lm: {
        registerMcpServerDefinitionProvider(id: string, provider: {
            readonly onDidChangeMcpServerDefinitions: vscode.Event<void>;
            provideMcpServerDefinitions(): Promise<unknown[]>;
        }): vscode.Disposable;
    };
    readonly McpStdioServerDefinition: new (
        label: string, command: string, args: string[], env: Record<string, string>,
    ) => unknown;
}

/** The MCP API when this VS Code has it (1.101 or later). */
function mcpApi(): McpApi | undefined {
    const api = vscode as unknown as Partial<McpApi>;
    return typeof api.lm?.registerMcpServerDefinitionProvider === 'function'
        && typeof api.McpStdioServerDefinition === 'function'
        ? api as McpApi : undefined;
}

export function activate(context: vscode.ExtensionContext) {
    const original = enabledOriginal(context);
    if (original) {
        void warnAboutOriginal(original);
        return;
    }
    if (vscode.env.uiKind === vscode.UIKind.Desktop) {
        void registerMcpServer(context);
    }
    let initialized = false;
    const placeholders: vscode.Disposable[] = [];
    const initialize = (): void => {
        if (initialized) return;
        initialized = true;
        for (const registration of placeholders) registration.dispose();
        initializeSysML(context);
    };
    const getProvider = (): LspModelProvider => {
        initialize();
        return (sysml as SysMLContext).lspModelProvider;
    };
    const markdownPreview = registerMarkdownPreview(context, getProvider, async () => {
        initialize();
        await getLanguageClient()?.start();
    }, () => {
        initialize();
        return sysml?.documentDiagrams.modelSource;
    });
    const commands = context.extension.packageJSON.contributes?.commands as
        { command: string }[] | undefined;
    for (const contribution of commands ?? []) {
        if (contribution.command === 'sysml.exportMarkdownDiagrams') continue;
        placeholders.push(vscode.commands.registerCommand(contribution.command, (...args: unknown[]) => {
            initialize();
            return vscode.commands.executeCommand(contribution.command, ...args);
        }));
    }
    for (const view of ['sysmlModelExplorer']) {
        placeholders.push(vscode.window.registerTreeDataProvider<vscode.TreeItem>(view, {
            getTreeItem: item => item,
            getChildren: () => { initialize(); return []; },
        }));
    }
    context.subscriptions.push(...placeholders,
        vscode.workspace.onDidOpenTextDocument(document => { if (isModelDocument(document)) initialize(); }),
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor && isModelDocument(editor.document)) initialize();
        }),
    );
    if (vscode.workspace.textDocuments.some(isModelDocument)) initialize();
    else if (vscode.workspace.workspaceFolders?.length) {
        let disposed = false;
        context.subscriptions.push(new vscode.Disposable(() => { disposed = true; }));
        void findWorkspaceModelFiles().then(files => {
            if (!disposed && files.length > 0) initialize();
        }, error => {
            void vscode.window.showWarningMessage(`SysML startup file discovery failed: ${String(error)}`);
        });
    }
    return markdownPreview;
}

function initializeSysML(context: vscode.ExtensionContext): void {
    const activationStarted = Date.now();
    initializeTelemetry(context);
    registerIssueReport(context);
    // Create dedicated output channel for logging
    const outputChannel = vscode.window.createOutputChannel('SysML', { log: true });
    context.subscriptions.push(outputChannel);
    initLog(outputChannel);

    outputChannel.appendLine('SysML v2.0 extension is now active');

    // ─── LSP Client ────────────────────────────────────────────────
    // The language server (sysml-v2-lsp) provides all core language
    // features: diagnostics, completions, hover, go-to-definition,
    // references, rename, formatting, code actions, semantic tokens,
    // CodeLens, inlay hints, document symbols, folding ranges, etc.
    const client = startLanguageClient(context, outputChannel, notifyServerParseDone);

    // ─── LSP Model Provider ───────────────────────────────────────
    // The model explorer and visualization panels query the LSP
    // server's `sysml/model` custom request.  All parsing is handled
    // by the language server — no extension-side parser.
    const lspModelProvider = new LspModelProvider(client);
    outputChannel.appendLine('LSP model provider initialised');
    const documentDiagrams = registerDocumentDiagrams(context, () => lspModelProvider, outputChannel);

    // ─── Model Explorer ────────────────────────────────────────────
    const modelExplorerProvider = new ModelExplorerProvider(documentDiagrams.modelSource);
    context.subscriptions.push(modelExplorerProvider);
    const modelExplorerTreeView = vscode.window.createTreeView('sysmlModelExplorer', {
        treeDataProvider: modelExplorerProvider,
        showCollapseAll: true,
    });
    modelExplorerProvider.setTreeView(modelExplorerTreeView);
    context.subscriptions.push(modelExplorerTreeView);
    // Set the initial workspace view mode context for menu icons
    vscode.commands.executeCommand('setContext', 'sysml.workspaceViewMode', modelExplorerProvider.getWorkspaceViewMode());

    // ─── Parse Orchestrator ────────────────────────────────────────
    const parseOrchestrator = new ParseOrchestrator(
        {
            showProgress: (f) => showParseProgress(f),
            hideProgress: () => hideParseProgress(),
            loadModelExplorer: (doc, token) => modelExplorerProvider.loadDocument(doc, token),
            revealInWorkspaceExplorer: (uri) => modelExplorerProvider.revealActiveDocument(uri),
            isWorkspaceMode: () => modelExplorerProvider.isWorkspaceMode(),
            getLastStats: () => modelExplorerProvider.getLastStats(),
            updateMetrics: (stats, uri) => updateModelMetrics(stats, uri),
            updateServerStats: async () => {
                const serverStats = await lspModelProvider.getServerStats();
                if (serverStats) setStatusBarServerStats(serverStats);
            },
            pushResolvedTypes: async () => undefined,
            notifyVisualization: (uri) => {
                documentDiagrams.notifyFileChanged(uri);
            },
            log: (msg) => outputChannel?.appendLine(msg),
        },
        {
            getVisibleSysMLEditors: () =>
                vscode.window.visibleTextEditors
                    .filter(e => isModelDocument(e.document) && !e.document.isClosed)
                    .map(e => ({ uri: e.document.uri.toString(), document: e.document })),
            getActiveSysMLEditor: () => {
                const e = activeModelEditor();
                if (e && !e.document.isClosed) {
                    return { uri: e.document.uri.toString(), document: e.document };
                }
                return undefined;
            },
        },
    );

    sysml = { extension: context, outputChannel, lspModelProvider, documentDiagrams, modelExplorerProvider, parseOrchestrator };
    const workspace = createWorkspaceLoader(sysml);
    registerEditorCommands(sysml);
    registerModelExplorerCommands(sysml, workspace);
    registerPanels(sysml);
    registerWorkspaceEvents(sysml, workspace);

    telemetry?.activated(Date.now() - activationStarted);
}

export function deactivate(): PromiseLike<void> | undefined {
    sysml?.outputChannel.appendLine('SysML v2.0 extension is now deactivated');

    // Clean up resources
    disposeStatusBar();
    if (ModelDashboardPanel.currentPanel) {
        ModelDashboardPanel.currentPanel.dispose();
    }

    // Stop the language server
    return stopLanguageClient();
}
