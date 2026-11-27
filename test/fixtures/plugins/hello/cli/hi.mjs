// the hello plugin's dash-cli command (plugin.json `cli`): prints what dash-cli passed in
export function run({ server, token, out, chalk }) {
  out.write(chalk.gray(`hi from ${server}${token ? ' (with a token)' : ''}\n`));
}
