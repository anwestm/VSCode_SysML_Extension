/**
 * The analysis panels: Impact Analysis, Model Workbench and Model Metrics,
 * all on the model the diagrams use.
 */
import * as vscode from 'vscode';
import type { ModelTreeItem } from '../explorer/modelExplorerProvider';
import { ArchitectureExplorerPanel } from '../panels/architectureExplorerPanel';
import { ModelDashboardPanel } from '../panels/modelDashboardPanel';
import { ModelWorkbenchPanel } from '../panels/modelWorkbenchPanel';
import { cancelModelOperations } from '../resourceLimits';
import { telemetry } from '../telemetry';
import { activeModelEditor, modelSourceOf, type SysMLContext } from './sysmlContext';

export function registerPanels(sysml: SysMLContext): void {
    const { extension: context, lspModelProvider } = sysml;
    const modelSource = () => modelSourceOf(sysml);

    // ─── Model Dashboard ────────────────────────────────────────────
    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.showArchitectureExplorer',
            async (target?: vscode.Uri | ModelTreeItem, position?: vscode.Position) => {
                const source = modelSource();
                if (!source) return;
                const uri = target instanceof vscode.Uri ? target : target?.elementUri;
                await ArchitectureExplorerPanel.createOrShow(context.extensionUri, source, {
                    uri, position: position ?? (target && !(target instanceof vscode.Uri) ? target.elementRange.start : undefined),
                });
            }),
        // Analyze an element at once: from a diagram node, the Diagrams or Model tree, the Properties view or the editor.
        vscode.commands.registerCommand('sysml.analyzeImpact',
            async (target?: ModelTreeItem | { elementId?: string } | vscode.Uri) => {
                const source = modelSource();
                if (!source) return;
                let uri: vscode.Uri | undefined;
                let position: vscode.Position | undefined;
                let elementId: string | undefined;
                if (target instanceof vscode.Uri) {
                    uri = target;
                } else if (target && 'elementUri' in target) {
                    elementId = target.element.id;
                } else if (target && 'elementId' in target && target.elementId) {
                    elementId = target.elementId;
                }
                if (!uri && !elementId) {
                    const editor = activeModelEditor();
                    if (!editor) {
                        void vscode.window.showInformationMessage('Place the cursor on a SysML element to analyze its impact.');
                        return;
                    }
                    uri = editor.document.uri;
                    position = editor.selection.active;
                }
                await ArchitectureExplorerPanel.createOrShow(context.extensionUri, source,
                    { uri, position, elementId, run: 'removal' });
            }),
        new vscode.Disposable(() => ArchitectureExplorerPanel.currentPanel?.dispose()),
        vscode.commands.registerCommand('sysml.cancelOperations', cancelModelOperations),
        new vscode.Disposable(cancelModelOperations),
        vscode.commands.registerCommand('sysml.showModelWorkbench',
            async (target?: vscode.Uri | ModelTreeItem) => {
                const uri = target instanceof vscode.Uri ? target : target?.elementUri;
                const packageName = target && !(target instanceof vscode.Uri)
                    && target.element.kind === 'package' ? target.element.name : undefined;
                const source = modelSource();
                if (!source) return;
                await ModelWorkbenchPanel.createOrShow(context.extensionUri, source, uri, packageName);
            }),
        new vscode.Disposable(() => ModelWorkbenchPanel.currentPanel?.dispose()),
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('sysml.showModelDashboard', async (target?: vscode.Uri | ModelTreeItem) => {
            let fileUri: vscode.Uri | undefined;
            let packageName: string | undefined;

            if (target instanceof vscode.Uri) {
                fileUri = target;
            } else if (target && typeof target === 'object' && 'elementUri' in target) {
                // Tree item from Model Explorer package nodes.
                const treeItem = target as ModelTreeItem;
                fileUri = treeItem.elementUri;
                if (treeItem.element.kind === 'package') {
                    packageName = treeItem.element.qualifiedName;
                }
            }

            ModelDashboardPanel.createOrShow(context.extensionUri, lspModelProvider, fileUri, packageName, modelSource());
            telemetry?.panelOpened('dashboard');
        })
    );

}
