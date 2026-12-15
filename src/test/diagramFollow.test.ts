/**
 * Following the editor's cursor in diagram panels: every panel has the Follow
 * toggle, one panel follows at a time, and turning it off closes no panel.
 * The panels are built on the VS Code mock and never rendered; the cursor
 * itself is covered by diagramWorkflowIntegration.test.ts.
 */

import * as assert from 'assert';
import * as vscode from 'vscode';
import { DiagramPanel } from '../diagram/host/diagramPanel';
import type { DiagramHost } from '../diagram/host/diagramHost';

const host = { extensionUri: vscode.Uri.file('/extension') } as unknown as DiagramHost;

suite('Diagram panels: following the cursor', () => {
    teardown(() => {
        for (const panel of DiagramPanel.all()) panel.dispose();
    });

    test('a panel opened to follow follows; an ordinary panel does not', () => {
        const live = DiagramPanel.openFollowing(host, 'auto:general:A');
        const plain = DiagramPanel.open(host, 'auto:general:B');
        assert.ok(live.following);
        assert.ok(!plain.following);
        assert.strictEqual(DiagramPanel.followingPanel, live);
        assert.strictEqual(DiagramPanel.openFollowing(host, 'auto:general:C'), live, 'opening it again reuses the panel that follows');
    });

    test('one panel follows at a time, and turning it on elsewhere closes nothing', () => {
        const live = DiagramPanel.openFollowing(host, 'auto:general:A');
        const plain = DiagramPanel.open(host, 'auto:general:B');
        plain.setFollowing(true);
        assert.strictEqual(DiagramPanel.followingPanel, plain);
        assert.ok(!live.following, 'the panel that followed stops');
        assert.strictEqual(DiagramPanel.all().length, 2);
    });

    test('turned off, a panel stays open on its view and is that view\'s panel if it has none', () => {
        const live = DiagramPanel.openFollowing(host, 'auto:general:A');
        live.setFollowing(false);
        assert.strictEqual(DiagramPanel.followingPanel, undefined);
        assert.strictEqual(live.viewId, 'auto:general:A');
        assert.strictEqual(DiagramPanel.open(host, 'auto:general:A'), live);
        assert.strictEqual(DiagramPanel.all().length, 1);
    });

    test('turned off on a view that has a panel already, both stay open', () => {
        const plain = DiagramPanel.open(host, 'auto:general:A');
        const live = DiagramPanel.openFollowing(host, 'auto:general:A');
        live.setFollowing(false);
        assert.strictEqual(DiagramPanel.all().length, 2, 'no panel is closed');
        assert.strictEqual(DiagramPanel.open(host, 'auto:general:A'), plain, 'the view keeps its panel');
    });

    test('a panel following leaves the panels kept per view', () => {
        const plain = DiagramPanel.open(host, 'auto:general:A');
        plain.setFollowing(true);
        const other = DiagramPanel.open(host, 'auto:general:A');
        assert.notStrictEqual(other, plain, 'opening its view opens an ordinary panel');
    });

    test('turning following on asks for the cursor\'s diagram', () => {
        const started: DiagramPanel[] = [];
        const subscription = DiagramPanel.onDidStartFollowing(panel => started.push(panel));
        try {
            const plain = DiagramPanel.open(host, 'auto:general:A');
            plain.setFollowing(true);
            plain.setFollowing(true);
            assert.deepStrictEqual(started, [plain], 'once, when it starts');
        } finally {
            subscription.dispose();
        }
    });
});
