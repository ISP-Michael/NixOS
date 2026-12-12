-- lua_ls indexes only VIMRUNTIME; plugin modules are intentionally outside
-- workspace.library. Keep the plugin API unchecked in this file.
---@diagnostic disable: undefined-field
local P = require('pack')
local M = {}

function M.toggle()
  P.use('trouble.nvim')
  vim.cmd('Trouble diagnostics toggle')
end

P.register(
  'trouble.nvim',
  function()
    P.load('trouble.nvim')
    local trouble = require('trouble')
    trouble.setup()
  end
)

vim.keymap.set(
  'n',
  '<leader>xx',
  M.toggle,
  {
    desc = 'Trouble diagnostics'
  }
)

return M
