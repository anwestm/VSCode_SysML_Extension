/**
 * Editor commands: format, validate, hierarchies, problems, jump to a
 * definition, and flushing the language server's caches.
 */
import * as vscode from 'vscode';
import { activeModelEditor, parseSysMLDocument, type SysMLContext } from './sysmlContext';

export function registerEditorCommands(sysml: SysMLContext): void {
    const { extension: context, outputChannel, lspModelProvider } = sysml;
    const parse = (document: vscode.TextDocument) => parseSysMLDocument(sysml, document);

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.formatDocument', async () => {
            const editor = activeModelEditor();
            if (editor) {
                await vscode.commands.executeCommand('editor.action.formatDocument');
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.validateModel', async () => {
            const editor = activeModelEditor();
            if (editor) {
                // Diagnostics are provided by the LSP server.
                const diagnostics = vscode.languages.getDiagnostics(editor.document.uri);
                vscode.window.showInformationMessage(
                    `Validation: ${diagnostics.length} issue(s) found`
                );
            }
        })
    );


    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.clearCache', async () => {
            const result = await lspModelProvider.clearServerCaches();
            if (result) {
                const total = result.documents + result.symbolTables + result.semanticTokens;
                vscode.window.showInformationMessage(
                    `SysML: Flushed ${total} cache entries (${result.documents} docs, ${result.symbolTables} STs, ${result.semanticTokens} tokens)`,
                );
                outputChannel.appendLine(
                    `[Cache] Cleared — ${result.documents} docs, ${result.symbolTables} symbol tables, ${result.semanticTokens} token sets`,
                );
            } else {
                vscode.window.showWarningMessage('SysML: LSP server did not respond — cache not cleared');
                outputChannel.appendLine('[Cache] Clear failed — LSP not reachable');
                return;
            }

            // Re-parse the active SysML file so the UI refreshes immediately
            const editor = activeModelEditor();
            if (editor) {
                parse(editor.document);
            }
        })
    );


    // ─── Type Hierarchy / Call Hierarchy ───────────────────────
    // The LSP server implements typeHierarchy & callHierarchy. These
    // commands surface VS Code's built-in hierarchy views from the
    // command palette for SysML files.
    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.showTypeHierarchy', () => {
            const editor = activeModelEditor();
            if (editor) {
                vscode.commands.executeCommand('editor.showTypeHierarchy');
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.showCallHierarchy', () => {
            const editor = activeModelEditor();
            if (editor) {
                vscode.commands.executeCommand('editor.showCallHierarchy');
            }
        })
    );


    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.openProblemForUri', async (uriLike?: string | vscode.Uri) => {
            let targetUri: vscode.Uri | undefined;
            if (typeof uriLike === 'string') {
                try { targetUri = vscode.Uri.parse(uriLike); } catch { /* ignore */ }
            } else if (uriLike && typeof (uriLike as vscode.Uri).toString === 'function') {
                targetUri = uriLike as vscode.Uri;
            }

            if (!targetUri) {
                const editor = activeModelEditor();
                if (editor) {
                    targetUri = editor.document.uri;
                }
            }

            if (!targetUri) {
                await vscode.commands.executeCommand('workbench.actions.view.problems');
                return;
            }

            const diagnostics = vscode.languages.getDiagnostics(targetUri)
                .filter(d => d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning)
                .sort((a, b) => {
                    if (a.severity !== b.severity) {
                        return a.severity - b.severity; // Error first
                    }
                    if (a.range.start.line !== b.range.start.line) {
                        return a.range.start.line - b.range.start.line;
                    }
                    return a.range.start.character - b.range.start.character;
                });

            if (diagnostics.length > 0) {
                const doc = await vscode.workspace.openTextDocument(targetUri);
                const editor = await vscode.window.showTextDocument(doc, { preview: false, preserveFocus: false });
                const pos = diagnostics[0].range.start;
                const sel = new vscode.Selection(pos, pos);
                editor.selection = sel;
                editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
            }

            await vscode.commands.executeCommand('workbench.actions.view.problems');
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.jumpToDefinition', (uri: vscode.Uri, range: vscode.Range) => {
            if (!uri || !range) {
                vscode.window.showWarningMessage('Cannot navigate: missing location information');
                return;
            }

            vscode.window.showTextDocument(uri, {
                preserveFocus: false,
                preview: false
            }).then(editor => {
                // Set selection and reveal the range
                editor.selection = new vscode.Selection(range.start, range.end);
                editor.revealRange(range, vscode.TextEditorRevealType.InCenter);

                // Create a prominent highlight for the selected element
                const decorationType = vscode.window.createTextEditorDecorationType({
                    backgroundColor: 'rgba(255, 215, 0, 0.4)', // Gold background
                    border: '2px solid #FFD700', // Gold border
                    borderRadius: '3px',
                    isWholeLine: false,
                    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
                });

                editor.setDecorations(decorationType, [range]);

                // Clear the highlight after 3 seconds
                setTimeout(() => {
                    decorationType.dispose();
                }, 3000);
            });
        })
    );

}
