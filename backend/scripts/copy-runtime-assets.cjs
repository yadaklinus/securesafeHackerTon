const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const runtimeFiles = [
    'services/flutterwaveProvider.js',
    'services/monnifyProvider.js',
    'services/paystackProvider.js',
    'lib/providerClient.js'
];

for (const file of runtimeFiles) {
    const source = path.join(root, file);
    const dest = path.join(root, 'dist', file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest);
}

fs.cpSync(path.join(root, 'public'), path.join(root, 'dist', 'public'), { recursive: true });
