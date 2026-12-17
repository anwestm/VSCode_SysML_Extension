import { snapshotPositions } from '../diagram/layout/positions';
import { fixtureNames, renderFixture } from './helpers/notationFixtures';
import { assertWellFormed } from './helpers/layoutChecks';
suite('proto eval4', () => {
    test('down', async function () {
        this.timeout(600000);
        let total = 0, autoOk = 0, savedOk = 0;
        const broken: string[] = [];
        for (const name of fixtureNames()) {
            let a;
            try { a = await renderFixture(name, { direction: 'down' }); } catch { continue; }
            if (a.layout.graph.layout === 'sequence') continue;
            total++;
            try { assertWellFormed(a, name); autoOk++; } catch { /* */ }
            const b = await renderFixture(name, { direction: 'down' }, snapshotPositions(a.layout));
            try { assertWellFormed(b, name); savedOk++; } catch { broken.push(name); }
        }
        console.log(JSON.stringify({ total, autoOk, savedOk }), broken.join(' '));
    });
});
