import { execFileSync } from 'node:child_process';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
}

console.log(`branch: ${git('branch', '--show-current')}`);
console.log(`status:\n${git('status', '--short') || '(clean)'}`);
console.log(`upstream:\n${git('status', '--short', '--branch').split('\n')[0]}`);
console.log(`remotes:\n${git('remote', '-v') || '(none)'}`);
console.log(`tracked files:\n${git('ls-files') || '(none)'}`);
