extends RefCounted

# Keeps D-pad / stick / arrow-key focus inside a popup that sits on top of the
# main menu (the first-launch nudge, the lesson picker).
#
# Both popups are plain Controls, not Windows, so Godot's directional focus
# search treats the menu behind them as neighbours: one press down from "Show me
# the ropes" used to land on an army dropdown behind the popup, and A opened it.
# Explicit neighbours stop the search from ever leaving the popup. Mouse clicks
# are untouched, so the nudge stays as non-modal as it was meant to be.

# While a visible control is in this group PadRouter leaves the pad to Godot's own
# UI navigation. Without it the router spends B on releasing focus and the popup's
# ui_cancel handler never sees the press, so B could not close the popup.
const PAD_MODAL_GROUP := "pad_native_nav_modal"


# Chain `buttons` in order along one axis. The ends, and the other axis, point
# back at the button itself.
static func confine(buttons: Array, vertical: bool) -> void:
	for i in buttons.size():
		var b: Control = buttons[i]
		var here := NodePath(".")
		var prev: NodePath = b.get_path_to(buttons[i - 1]) if i > 0 else here
		var next: NodePath = b.get_path_to(buttons[i + 1]) if i < buttons.size() - 1 else here
		b.focus_neighbor_top = prev if vertical else here
		b.focus_neighbor_bottom = next if vertical else here
		b.focus_neighbor_left = here if vertical else prev
		b.focus_neighbor_right = here if vertical else next
		b.focus_previous = prev
		b.focus_next = next


# What had focus before the popup took it, so closing can give it back. A popup
# re-opened while already up must not remember one of its own buttons.
static func owner_outside(panel: Control) -> Control:
	var f := panel.get_viewport().gui_get_focus_owner()
	return null if f == null or panel.is_ancestor_of(f) else f


# Hide the popup and return focus to `back_to`, but only if the popup still had
# it: a mouse player may already have clicked something else on the menu.
static func hide_and_restore(panel: Control, back_to) -> void:  # untyped: it may have been freed
	var f := panel.get_viewport().gui_get_focus_owner()
	var had_focus := f != null and panel.is_ancestor_of(f)
	panel.visible = false
	if had_focus and is_instance_valid(back_to) and back_to.is_visible_in_tree():
		back_to.grab_focus()
