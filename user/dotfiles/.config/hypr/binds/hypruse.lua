-- Emergency stop for the hypruse MCP bridge (desktop Computer Use).
local P = require('profile')

hl.bind(
  P.mainMod .. ' + SHIFT + BackSpace',
  hl.dsp.exec_cmd('hypruse stop')
)
