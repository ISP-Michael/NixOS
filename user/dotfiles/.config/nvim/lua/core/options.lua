local option = vim.opt
-- Editing
option.mouse = 'a'
option.tabstop = 4
option.wrap = false
option.number = true
option.shiftwidth = 4
option.smarttab = true
option.softtabstop = 4
option.showmode = false
option.expandtab = true
option.autoindent = true
option.undofile = true

-- Search
option.ignorecase = true
option.updatetime = 250
option.timeoutlen = 300

-- Persistence
option.swapfile = false
local undodir = vim.fn.stdpath('cache') .. '/undo'
vim.fn.mkdir(undodir, 'p')
option.undodir = undodir

-- UI
option.cursorline = true
option.relativenumber = true
option.clipboard = 'unnamedplus'
option.signcolumn = 'yes:1'
option.smoothscroll = true
option.fillchars = { eob = ' ' }
option.showtabline = 0
option.pumheight = 10
option.pumwidth = 30
option.pummaxwidth = 0
option.pumborder = 'rounded'
option.pumblend = 0
option.completeopt = {
  'menu',
  'menuone',
  'noinsert',
  'fuzzy'
}

-- Documentation is shown only in the explicit <C-k> window, never in the
-- side popup next to the completion menu.

local function fix_float_normal()
  local normal = vim.api.nvim_get_hl(
    0,
    {
      name = 'Normal'
    }
  )
  vim.api.nvim_set_hl(
    0,
    'FloatNormal',
    {
      fg = normal.fg,
      bg = normal.bg
    }
  )
end

fix_float_normal()
vim.api.nvim_create_autocmd(
  'ColorScheme',
  {
    callback = fix_float_normal
  }
)

vim.g.mapleader = ' '
vim.g.maplocalleader = ','
