import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformWithOxc } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const ACTIVE_DIRS = [
    path.join(SRC, 'api'),
    path.join(SRC, 'auth'),
    path.join(SRC, 'config'),
    path.join(SRC, 'hooks'),
    path.join(SRC, 'layouts'),
    path.join(SRC, 'pages'),
    path.join(SRC, 'styles'),
    path.join(SRC, 'components', 'auth'),
    path.join(SRC, 'components', 'management'),
    path.join(SRC, 'components', 'team'),
    path.join(SRC, 'components', 'tickets')
];

const ACTIVE_FILES = [
    path.join(SRC, 'App.jsx'),
    path.join(SRC, 'main.jsx'),
    path.join(SRC, 'index.css'),
    path.join(SRC, 'components', 'BrandLogo.jsx'),
    path.join(SRC, 'modules', 'service-desk', 'TechnicianWorkspace.jsx')
];

function walkFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full));
        else if (/\.(js|jsx|css)$/i.test(entry.name)) out.push(full);
    }
    return out;
}

function stripComments(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '$1');
}

async function main() {
    const files = [...new Set([
        ...ACTIVE_FILES.filter(file => fs.existsSync(file)),
        ...ACTIVE_DIRS.filter(dir => fs.existsSync(dir)).flatMap(walkFiles)
    ])];

    const issues = [];

    for (const file of files) {
        const rel = path.relative(ROOT, file).replace(/\\/g, '/');
        const content = fs.readFileSync(file, 'utf8');

        if (/\.(js|jsx)$/i.test(file)) {
            try {
                await transformWithOxc(content, file, {
                    lang: file.endsWith('.jsx') ? 'jsx' : 'js'
                });
            } catch (error) {
                issues.push(`${rel}: Syntax/JSX error — ${error.message}`);
            }

            // Check relative imports resolve to existing files
            const importRe = /(?:import|from)\s+['"](\.[^'"]+)['"]/g;
            let match;
            while ((match = importRe.exec(content)) !== null) {
                const target = path.resolve(path.dirname(file), match[1]);
                if (!fs.existsSync(target)) {
                    issues.push(`${rel}: Broken relative import '${match[1]}'`);
                }
            }

            const codeOnly = stripComments(content);
            if (/\bconsole\.log\s*\(/.test(codeOnly)) {
                issues.push(`${rel}: Unexpected console.log() debug call`);
            }
            if (/\bdebugger\b/.test(codeOnly)) {
                issues.push(`${rel}: Unexpected debugger statement`);
            }
            if (/dangerouslySetInnerHTML|\beval\s*\(/.test(codeOnly)) {
                issues.push(`${rel}: Forbidden unsafe DOM/eval pattern`);
            }
            if (/demo\.super@|lead\.alpha@|member\.alpha@|client\.alpha@|demo-credentials/i.test(codeOnly)) {
                issues.push(`${rel}: Demo credential email/path leaked in source`);
            }
            if (/#(?:080f1c|0b1423|14243a|00d6d0)\b/i.test(codeOnly)) {
                issues.push(`${rel}: Legacy dark-theme color hex detected`);
            }
            if (/\b(?:Team Lead|Team Member)s?\b/.test(codeOnly)) {
                issues.push(`${rel}: Legacy 'Team Lead' / 'Team Member' UI string detected`);
            }
            if (/\bResolving\b/.test(codeOnly)) {
                issues.push(`${rel}: Legacy visible 'Resolving' label detected`);
            }
        } else if (file.endsWith('.css')) {
            if (/#(?:080f1c|0b1423|14243a|00d6d0)\b/i.test(content)) {
                issues.push(`${rel}: Legacy dark-theme color hex detected in stylesheet`);
            }
        }
    }

    if (issues.length > 0) {
        console.error(`Frontend lint failed with ${issues.length} issue(s):`);
        for (const issue of issues) console.error(` - ${issue}`);
        process.exit(1);
    }

    console.log(`Frontend lint passed (${files.length} active JS/JSX/CSS files verified cleanly).`);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
