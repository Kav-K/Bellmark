package com.kaveenk.bellmark;

import static com.kaveenk.bellmark.Ui.*;

import android.app.AlertDialog;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Due items get quick actions. Future occurrences only offer review or skip. */
final class AgendaScreen {
  private final MainActivity owner;
  private final State state;
  private final Ui ui;
  private final Board board;

  AgendaScreen(MainActivity activity) {
    owner = activity;
    state = owner.state;
    ui = owner.ui;
    board = state.board;
  }

  void show(LinearLayout col, boolean all) {
    LinearLayout top = ui.row();
    ui.flex(top, ui.logo(false));
    ui.add(top, ui.button("Settings", ui.leaf, ui.shade, () -> owner.preferences(true)), 5);
    ui.add(col, top, 0);
    ui.add(col, ui.text(board.date(board.now()), 15, ui.secondary, false), 22);
    ui.add(col, ui.heading(all ? "All reminders" : "Today", 34, ui.ink), 5);
    LinearLayout switcher = ui.row();
    String label = "All " + board.items.size();
    var today =
        ui.button(
            "Today", all ? ui.secondary : WHITE, all ? ui.mint : GREEN, () -> owner.mode(false));
    var list =
        ui.button(label, all ? WHITE : ui.secondary, all ? GREEN : ui.mint, () -> owner.mode(true));
    today.setSelected(!all);
    list.setSelected(all);
    ui.add(switcher, today, 0);
    ui.add(switcher, list, 10);
    ui.add(col, switcher, 16);
    if (!board.configured)
      tip(col, "Set your time zone", "Choose which clock your reminders follow.");
    else if (!board.preferences.optBoolean("enabled"))
      tip(col, "Delivery is paused", "Resume in Settings to receive reminders.");
    else if (!board.device.optBoolean("enabled") && state.hasPush())
      tip(col, "Get a heads-up", "Enable private alerts on this phone.");
    String last = "";
    for (Board.Item item : board.items) {
      String group = board.group(item.due);
      if (!all && !group.equals("Due now") && !group.equals("Later today")) continue;
      if (!group.equals(last)) {
        ui.label(col, group);
        last = group;
      }
      ui.add(col, card(item), 10);
    }
    if (last.isEmpty()) {
      LinearLayout card = ui.card(ui.shade);
      ui.add(card, ui.heading(all ? "A fresh start" : "You’re all caught up", 24, ui.ink), 0);
      if (board.items.isEmpty())
        ui.add(
            card,
            ui.text(
                "Add your first reminder here or use /remind in Discord.", 16, ui.secondary, false),
            9);
      else {
        Board.Item next = board.items.get(0);
        ui.add(
            card,
            ui.text(
                "Next · " + board.date(next.due) + " · " + board.time(next.due), 14, ui.leaf, true),
            12);
        ui.add(card, ui.text(next.note, 16, ui.ink, false), 8);
        ui.click(card, () -> details(next));
      }
      ui.add(col, card, 22);
    }
    if (board.configured)
      ui.add(
          col,
          ui.text("Times in " + board.zone.getId().replace('_', ' '), 13, ui.secondary, false),
          18);
  }

  private void tip(LinearLayout col, String title, String caption) {
    LinearLayout tip = ui.card(ui.mint);
    ui.add(tip, ui.text(title + "   ›", 16, ui.ink, true), 0);
    ui.add(tip, ui.text(caption, 14, ui.secondary, false), 5);
    ui.click(tip, () -> owner.preferences(true));
    ui.add(col, tip, 18);
  }

  private LinearLayout card(Board.Item item) {
    boolean due = item.due <= board.now();
    LinearLayout card = ui.card(due ? ui.blush : ui.shade);
    LinearLayout summary = ui.row(), info = ui.column();
    String at =
        (item.important ? "⚑  " : "")
            + (due && !board.day(item.due).equals(board.day(board.now()))
                ? board.date(item.due) + "  ·  "
                : "")
            + board.time(item.due);
    ui.add(info, ui.text(at, 15, due ? ui.rust : ui.leaf, true), 0);
    TextView text = ui.text(item.note, 17, ui.ink, true);
    text.setMaxLines(3);
    text.setEllipsize(android.text.TextUtils.TruncateAt.END);
    ui.add(info, text, 7);
    if (!item.detail().isEmpty()) ui.add(info, ui.text(item.detail(), 14, ui.secondary, false), 7);
    ui.flex(summary, info);
    var arrow = ui.text("›", 23, ui.secondary, false);
    arrow.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
    ui.add(summary, arrow, 8);
    ui.click(summary, () -> details(item));
    summary.setContentDescription(
        (item.important ? "Important. " : "") + item.note + ". " + at + ". " + item.detail());
    ui.add(card, summary, 0);
    if (due) {
      boolean wide =
          owner.getResources().getConfiguration().screenWidthDp >= 345
              && owner.getResources().getConfiguration().fontScale <= 1.25;
      LinearLayout actions = wide ? ui.row() : ui.column();
      var done = ui.primary("✓   Done", () -> state.change(item, "done", 0));
      done.setContentDescription("Done");
      var snooze = ui.secondary("10 min", () -> state.change(item, "snooze", 10));
      snooze.setContentDescription("Snooze 10 minutes");
      done.setEnabled(!state.working);
      snooze.setEnabled(!state.working);
      ui.add(actions, done, 0);
      ui.add(actions, snooze, 10);
      ui.add(card, actions, 14);
    }
    return card;
  }

  private void details(Board.Item item) {
    LinearLayout box = ui.column();
    ui.pad(box, 23, 21);
    var sc = new android.widget.ScrollView(owner);
    sc.addView(box);
    ui.add(
        box,
        ui.text(
            item.important ? "Important" : "Reminder",
            15,
            item.important ? ui.rust : ui.secondary,
            true),
        0);
    var title = ui.heading(item.note, 24, ui.ink);
    title.setTextIsSelectable(true);
    ui.add(box, title, 13);
    ui.add(
        box,
        ui.text(
            board.date(item.due)
                + "  ·  "
                + board.time(item.due)
                + " "
                + board.zone.getId().replace('_', ' '),
            16,
            ui.ink,
            false),
        10);
    if (!item.detail().isEmpty()) ui.add(box, ui.text(item.detail(), 15, ui.secondary, false), 10);
    if (item.next != 0)
      ui.add(
          box,
          ui.text(
              "Next · " + board.date(item.next) + " · " + board.time(item.next),
              14,
              ui.secondary,
              false),
          9);
    AlertDialog dialog =
        new AlertDialog.Builder(owner).setView(sc).setNegativeButton("Close", null).create();
    if (item.due <= board.now()) {
      ui.add(
          box,
          ui.primary(
              "Done",
              () -> {
                dialog.dismiss();
                state.change(item, "done", 0);
              }),
          19);
      ui.add(
          box,
          ui.secondary(
              "Snooze",
              () ->
                  owner.choose(
                      "Snooze for",
                      new String[] {"10 minutes", "30 minutes", "1 hour"},
                      -1,
                      n -> state.change(item, "snooze", new int[] {10, 30, 60}[n]))),
          9);
    } else if (item.recurring) {
      ui.add(
          box,
          ui.secondary(
              "Skip this occurrence",
              () -> {
                dialog.dismiss();
                state.change(item, "skip", 0);
              }),
          19);
    }
    ui.add(
        box,
        ui.plain(
            item.recurring ? "Cancel series" : "Cancel reminder",
            ui.rust,
            () ->
                owner.confirm(
                    item.recurring ? "Cancel the entire series?" : "Cancel this reminder?",
                    item.recurring
                        ? "This will remove all remaining occurrences."
                        : "You can undo this right after cancelling.",
                    item.recurring ? "Cancel entire series" : "Remove reminder",
                    () -> state.change(item, "cancel", 0))),
        10);
    owner.dialog(dialog);
  }
}
