/**
 * The Model tree's commands: refresh, its view modes, and showing it.
 */
import * as vscode from 'vscode';
import { telemetry } from '../telemetry';
import { activeModelEditor, type SysMLContext } from './sysmlContext';
import type { WorkspaceLoader } from './workspace';

export function registerModelExplorerCommands(sysml: SysMLContext, workspace: WorkspaceLoader): void {
    const { extension: context, modelExplorerProvider } = sysml;
    const loadWorkspaceSysMLFiles = workspace.load;

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.refreshModelTree', () => {
            if (vscode.workspace.workspaceFolders?.length) void loadWorkspaceSysMLFiles(true);
            else modelExplorerProvider.refresh();
        })
    );

    // Set initial context so the toggle button is only shown when a
    // multi-root or .code-workspace workspace is open.
    vscode.commands.executeCommand(
        'setContext',
        'sysml.hasWorkspace',
        vscode.workspace.workspaceFile !== undefined,
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.toggleModelExplorerViewMode', () => {
            if (!vscode.workspace.workspaceFile) {
                // Not a workspace — toggle is disabled but guard anyway
                return;
            }
            modelExplorerProvider.toggleWorkspaceViewMode();
            telemetry?.operation('explorer', 'change-mode', 'success');
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.switchToFileView', () => {
            modelExplorerProvider.setWorkspaceViewMode('byFile');
            telemetry?.operation('explorer', 'change-mode', 'success');
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.switchToSemanticView', () => {
            modelExplorerProvider.setWorkspaceViewMode('bySemantic');
            telemetry?.operation('explorer', 'change-mode', 'success');
        })
    );


    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.showModelExplorer', async () => {
            // Set context to make the view visible
            await vscode.commands.executeCommand('setContext', 'sysml.modelLoaded', true);
            // Focus the Model Explorer view in the sidebar
            await vscode.commands.executeCommand('sysmlModelExplorer.focus');

            // If there's an active SysML document, load it into the explorer
            const editor = activeModelEditor();
            if (editor) {
                modelExplorerProvider.loadDocument(editor.document);
            }
        })
    );

}
