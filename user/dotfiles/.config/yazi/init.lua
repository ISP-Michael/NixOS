local function theme_color(getter, fallback)
	local ok, value = pcall(getter)
	if ok and type(value) == "string" then
		return value
	end
	return fallback
end

local function hex_rgb(hex)
	local r = tonumber(hex:sub(2, 3), 16)
	local g = tonumber(hex:sub(4, 5), 16)
	local b = tonumber(hex:sub(6, 7), 16)
	if not (r and g and b) then
		return nil
	end
	return r, g, b
end

local function rgb_hex(r, g, b)
	return string.format(
		"#%02x%02x%02x",
		math.floor(r + 0.5),
		math.floor(g + 0.5),
		math.floor(b + 0.5)
	)
end

local function blend(fg, bg, alpha)
	local fr, fg_, fb = hex_rgb(fg)
	local br, bg_, bb = hex_rgb(bg)
	if not (fr and fg_ and fb and br and bg_ and bb) then
		return bg
	end
	return rgb_hex(
		fr * alpha + br * (1 - alpha),
		fg_ * alpha + bg_ * (1 - alpha),
		fb * alpha + bb * (1 - alpha)
	)
end

local function luminance(hex)
	local r, g, b = hex_rgb(hex)
	if not (r and g and b) then
		return nil
	end
	return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
end

-- The generated Noctalia flavor follows the wallpaper palette, while
-- theme.toml is static. Derive the selected-row surface from the palette:
-- a very light tint in the light theme, the old dark surface otherwise.
-- init.lua runs before the theme is loaded, so apply it on the first redraw.
local indicator_ready = false

local function apply_indicator(force)
	if indicator_ready and not force then
		return
	end
	local cwd_fg = theme_color(function() return th.mgr.cwd.fg end, nil)
	if not cwd_fg then
		return
	end
	local cwd_lum = luminance(cwd_fg)
	local light = cwd_lum ~= nil and cwd_lum < 0.5
	local bg = theme_color(function() return th.tabs.inactive.bg end, "#f9f9ff")
	local surface = theme_color(function() return th.mode.normal_alt.bg end, "#dee2f2")
	local selected_bg = light and blend(surface, bg, 0.25) or "#313244"

	th.indicator.current = ui.Style():bg(selected_bg)
	indicator_ready = true
end

-- Yazi rebuilds the theme when the terminal reports light/dark mode; the
-- Lua theme table is reset at the same time, so reapply after that event.
pcall(ps.sub, "theme", function() apply_indicator(true) end)

Header = {
	_id = "header",
}

function Header:new(area, tab)
	return setmetatable({
		_area = area,
		_tab = tab,
		_current = tab.current,
	}, { __index = self })
end

function Header:flags()
	local cwd = self._current.cwd
	local filter = self._current.files.filter
	local finder = self._tab.finder

	local t = {}
	if cwd.spec.is_search then
		t[#t + 1] = string.format("search: %s", cwd.spec.domain)
	end
	if filter then
		t[#t + 1] = string.format("filter: %s", filter)
	end
	if finder then
		t[#t + 1] = string.format("find: %s", finder)
	end
	return #t == 0 and "" or " (" .. table.concat(t, ", ") .. ")"
end

function Header:chip()
	local selected = #self._tab.selected
	local yanked = selected > 0 and 0 or #cx.yanked

	if selected > 0 then
		return {
			" " .. selected .. " ",
			th.mgr.count_selected
		}
	elseif yanked <= 0 then
		return nil
	elseif cx.yanked.is_cut then
		return {
			" " .. yanked .. " ",
			th.mgr.count_cut
		}
	else
		return {
			" " .. yanked .. " ",
			th.mgr.count_copied
		}
	end
end

function Header:redraw()
	local area = self._area
	if area.h < 1 or area.w < 3 then
		return {}
	end

	local chip = self:chip()
	local cw = chip and ui.width(chip[1]) or 0

	local pad = 1
	local x = area.x + 1
	local avail = math.max(0, area.w - x - pad - (cw > 0 and (cw + 1) or 0))
	local path = ui.truncate(
		ya.readable_path(tostring(self._current.cwd)) .. self:flags(),
		{
			max = avail,
			rtl = true
		}
	)
	local pw = ui.width(path)

	local chip_w = math.min(area.w - x, pw + pad + (cw > 0 and (cw + 1) or 0) + 1)

	local accent = theme_color(function() return th.mgr.border_style.fg end, "#0058bd")
	local path_fg = theme_color(function() return th.mgr.cwd.fg end, "#191b22")
	local chip_bg = theme_color(function() return th.tabs.inactive.bg end, "#f9f9ff")
	local s_accent = ui.Style():fg(accent)
	local s_chip = ui.Style():bg(chip_bg)
	local s_path = ui.Style():fg(path_fg)

	local mid = {
		ui.Span(string.rep(" ", pad)):style(s_accent),
		ui.Span(path):style(s_path),
	}
	if chip then
		mid[#mid + 1] = ui.Span(" "):style(s_chip)
		mid[#mid + 1] = ui.Span(chip[1]):style(chip[2])
	end

	return {
		ui.Line(mid):style(s_chip):area(
			ui.Rect {
				x = x,
				y = area.y,
				w = chip_w,
				h = 1
			}
		),
	}
end

function Header:reflow() return { self } end

-- Mouse events
function Header:click(event, up) end
function Header:scroll(event, step) end
function Header:touch(event, step) end

Root.layout = function(self)
	local area = self._area
	self._chunks = ui.Layout()
		:direction(ui.Layout.VERTICAL)
		:constraints({
			ui.Constraint.Length(1),              -- header
			ui.Constraint.Length(Tabs.height()),  -- tabs
			ui.Constraint.Fill(1),                -- panes
			ui.Constraint.Length(1),              -- separator line
			ui.Constraint.Length(1),              -- status bar
		})
		:split(area:pad(ui.Pad.xy(1)))
	self._sep = self._chunks[4]

	-- self._border = ui.Border(ui.Edge.ALL)
	-- 	:area(area)
	-- 	:type(ui.Border.PLAIN)
	-- 	:style(ui.Style():fg("#585b70"))
end

function Root:build()
	self._children = {
		Backdrop:new(self._area),
		Header:new(self._chunks[1], cx.active),
		Tabs:new(self._chunks[2]),
		Tab:new(self._chunks[3], cx.active),
		Status:new(self._chunks[5], cx.active),
		Modal:new(self._area),
	}
end

function Root:redraw()
	local elements = self._base or {}
	for _, child in ipairs(self._children) do
		elements = ya.list_merge(elements, ui.redraw(child))
	end
	-- сплошная линия над статусбаром, как в переключателе окон
	local sep = self._sep
	if sep and sep.w > 0 and sep.h > 0 then
		local accent = theme_color(function() return th.mgr.border_style.fg end, "#0058bd")
		elements[#elements + 1] = ui.Line(string.rep("─", sep.w))
			:style(ui.Style():fg(accent))
			:area(sep)
	end
	if self._border then
		elements[#elements + 1] = self._border
	end
	return elements
end

apply_indicator()
