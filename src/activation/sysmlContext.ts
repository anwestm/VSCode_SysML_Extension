/**
 * What the extension's parts share once SysML support starts
 * (`initializeSysML` in extension.ts): passed to each `register…` function
 * of this folder instead of module-level variables.
 */
import * as vscode from 'vscode';
import type { DocumentDiagrams } from '../diagram/host/register';
import type { ModelExplorerProvider } from '../explorer/modelExplorerProvider';
import { isModelDocument } from '../modelLanguage';
import type { ModelSource } from '../panels/modelSource';
import type { ParseOrchestrator } from '../parseOrchestrator';
import type { LspModelProvider } from '../providers/lspModelProvider';

export interface SysMLContext {
    readonly extension: vscode.ExtensionContext;
    readonly outputChannel: vscode.LogOutputChannel;
    readonly lspModelProvider: LspModelProvider;
    readonly documentDiagrams: DocumentDiagrams;
    readonly modelExplorerProvider: ModelExplorerProvider;
    readonly parseOrchestrator: ParseOrchestrator;
}

/** The model the diagrams use, shared by the analysis panels. */
export function modelSourceOf(sysml: SysMLContext): ModelSource {
    return sysml.documentDiagrams.modelSource;
}

/** The active editor, if it shows a SysML or KerML document. */
export function activeModelEditor(): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor;
    return editor && isModelDocument(editor.document) ? editor : undefined;
}

/**
 * Parse a SysML document for the **Model Explorer** and the diagrams only.
 * Language features (diagnostics, completions, hover, go-to-def, formatting,
 * etc.) are handled by the LSP server, which also does all parsing
 * (`sysml/model`); debounce, cancellation and cooldown are the
 * `ParseOrchestrator`'s.
 */
export function parseSysMLDocument(sysml: SysMLContext, document: vscode.TextDocument, options?: { skipProgress?: boolean }): void {
    // Invalidate the model cache so consumers get fresh data after the next parse
    sysml.lspModelProvider.invalidateCache(document.uri.toString());
    sysml.parseOrchestrator.requestParse(document, options);
}
