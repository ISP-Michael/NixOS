-- Print, then a letter: f = current monitor, r = region, w = active window,
-- a = all monitors. The script saves a lossless PNG, copies it to the
-- clipboard and resets the submap itself.
local P = require('profile')

if not P.commands.screenshot then
  return
end

local shot = P.commands.screenshot

local function capture(mode)
  return hl.dsp.exec_cmd(
    shot .. ' ' .. mode
  )
end

hl.bind(
  'Print',
  hl.dsp.submap(
    'screenshot'
  )
)

hl.define_submap(
  'screenshot',
  function()
    hl.bind(
      'f',
      capture('monitor')
    )
    hl.bind(
      'r',
      capture('region')
    )
    hl.bind(
      'w',
      capture('window')
    )
    hl.bind(
      'a',
      capture('all')
    )
    hl.bind(
      'Print',
      hl.dsp.submap(
        'reset'
      )
    )
    hl.bind(
      'escape',
      hl.dsp.submap(
        'reset'
      )
    )
  end
)
