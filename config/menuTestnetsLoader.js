// Emit only the selected testnets and their filtered public RPC URLs.
// The full deployments index never enters the client bundle.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

module.exports = function menuTestnetsLoader() {
  const done = this.async();
  const root = path.resolve(__dirname, '..');
  const indexPath = path.join(root, 'contracts/deployments/index.json');
  const selectorPath = path.join(root, 'app/menuTestnets.js');
  this.addDependency(indexPath);
  this.addDependency(selectorPath);
  Promise.resolve()
    .then(() => {
      const selectorUrl = pathToFileURL(selectorPath);
      selectorUrl.searchParams.set('t', String(fs.statSync(selectorPath).mtimeMs));
      return import(selectorUrl.href);
    })
    .then(({ selectMenuTestnets }) => {
      const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      done(null, `export default ${JSON.stringify(selectMenuTestnets(index))};`);
    })
    .catch(done);
};
