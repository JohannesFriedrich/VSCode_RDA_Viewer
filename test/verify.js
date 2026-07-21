// Ad-hoc verification script (not part of the extension build) that loads
// each generated fixture through the parser pipeline and prints the
// resulting view models, so we can manually eyeball correctness.

const path = require('path');
const fs = require('fs');
const { loadRdaFile } = require('../out/parser/index');
const { classifyAndBuild } = require('../out/render/classify');

async function main() {
  const dir = path.join(__dirname, 'fixtures');
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const full = path.join(dir, file);
    console.log('\n=== ' + file + ' ===');
    try {
      const raw = fs.readFileSync(full);
      const { objects, formatVersion } = await loadRdaFile(raw);
      console.log('format version:', formatVersion, 'objects:', objects.map((o) => o.name));
      for (const obj of objects) {
        const model = classifyAndBuild(obj.value);
        console.log(`-- ${obj.name ?? '(unnamed)'} --`, JSON.stringify(model).slice(0, 500));
      }
    } catch (err) {
      console.error('FAILED:', err.message);
    }
  }
}

main();
