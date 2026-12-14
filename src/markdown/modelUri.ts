import * as vscode from 'vscode';

/** Resolve relative model paths without allowing URI or workspace boundary escapes. */
export function resolveModelUri(
    model: string,
    markdown: vscode.Uri,
    roots: readonly vscode.Uri[],
): vscode.Uri {
    if (/^[a-z][a-z\d+.-]*:/i.test(model) || /^[\\/]/.test(model)
        || /[\\?#]/.test(model) || [...model].some(character => character.charCodeAt(0) < 32)
        || /%[a-f\d]{2}/i.test(model)) {
        throw new Error('Model must be a relative workspace path.');
    }
    const uri = vscode.Uri.joinPath(markdown, '..', model);
    if (!/\.(sysml|kerml)$/i.test(uri.path)) throw new Error('Model must be a .sysml or .kerml file.');
    if (!roots.some(root => root.scheme === uri.scheme && root.authority === uri.authority
        && (uri.path === root.path || uri.path.startsWith(`${root.path.replace(/\/$/, '')}/`)))) {
        throw new Error('Model path is outside the workspace.');
    }
    return uri;
}
