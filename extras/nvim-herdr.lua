-- Neovim side of dx-nav and dx-nvim-links (Herdr desktop app).
--
-- 1. Listens on ~/.cache/herdr-nvim/<terminal>.sock, so Herdr can send
--    ctrl-h/j/k/l to Neovim without lag, and Cmd-click on a file path can open
--    the file in the Neovim already running in that space.
-- 2. ctrl-h/j/k/l move between Neovim splits; at the edge they hand off to
--    Herdr's panes (dx-nav.edge).
--
-- Put this file in ~/.config/nvim/plugin/ (or require it from your config).
if not vim.env.HC_TERMINAL_ID then return end

local dir = vim.fn.expand("~/.cache/herdr-nvim")
vim.fn.mkdir(dir, "p")
local sock = dir .. "/" .. vim.env.HC_TERMINAL_ID .. ".sock"
-- Keep a live socket (an outer Neovim in the same terminal owns it); clear a dead one.
local live = vim.uv.fs_stat(sock) and pcall(function() vim.fn.chanclose(vim.fn.sockconnect("pipe", sock)) end)
if not live then
  os.remove(sock)
  pcall(vim.fn.serverstart, sock)
end

for key, d in pairs({ h = "left", j = "down", k = "up", l = "right" }) do
  vim.keymap.set("n", "<C-" .. key .. ">", function()
    local win = vim.api.nvim_get_current_win()
    vim.cmd("wincmd " .. key)
    if vim.api.nvim_get_current_win() == win then
      vim.system({ "herdr-app", "do", "dx-nav.edge:" .. d })
    end
  end, { silent = true, desc = "Window/pane " .. d })
end
