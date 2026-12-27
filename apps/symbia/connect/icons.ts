// Split from the Material client's connect-icons.svg sprite.
import icodex from './icons/codex.svg'
import iclaude_code from './icons/claude-code.svg'
import icursor from './icons/cursor.svg'
import ichatgpt from './icons/chatgpt.svg'
import igemini_cli from './icons/gemini-cli.svg'
import ivscode_copilot from './icons/vscode-copilot.svg'
import ideepseek_harness from './icons/deepseek-harness.svg'
import iopencode from './icons/opencode.svg'
import iopenclaw from './icons/openclaw.svg'
import iqoder_ide from './icons/qoder-ide.svg'
import iqoder_cli from './icons/qoder-cli.svg'
import iworkbuddy from './icons/workbuddy.svg'
export const icons: Record<string,typeof icodex> = {
  'codex': icodex,
  'claude-code': iclaude_code,
  'cursor': icursor,
  'chatgpt': ichatgpt,
  'gemini-cli': igemini_cli,
  'vscode-copilot': ivscode_copilot,
  'deepseek-harness': ideepseek_harness,
  'opencode': iopencode,
  'openclaw': iopenclaw,
  'qoder-ide': iqoder_ide,
  'qoder-cli': iqoder_cli,
  'workbuddy': iworkbuddy,
}
