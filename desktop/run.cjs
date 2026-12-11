const { spawn } = require('node:child_process');
const path = require('node:path');
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
environment.OMEXI_TEST_NODE ||= process.execPath;
const args = process.argv.slice(2);
const child = spawn(require('electron'), args.length ? args : ['.'], {
  cwd: path.join(__dirname, '..'), env: environment, stdio: 'inherit'
});
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { child.kill(); process.exit(signal === 'SIGINT' ? 130 : 143); });
}
