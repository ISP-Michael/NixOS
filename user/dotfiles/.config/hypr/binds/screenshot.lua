-- Print, then a letter: f = current monitor, r = region, w = active window,
-- a = all monitors. The script saves a lossless PNG, copies it to the
-- clipboard and resets the submap itself.
local P = require('profile')

if not P.commands.screenshot then
  return
end

local shot = P.commands.screenshot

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
      hl.dsp.exec_cmd(
        shot .. ' monitor'
      )
    )
    hl.bind(
      'r',
      hl.dsp.exec_cmd(
        shot .. ' region'
      )
    )
    hl.bind(
      'w',
      hl.dsp.exec_cmd(
        shot .. ' window'
      )
    )
    hl.bind(
      'a',
      hl.dsp.exec_cmd(
        shot .. ' all'
      )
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
