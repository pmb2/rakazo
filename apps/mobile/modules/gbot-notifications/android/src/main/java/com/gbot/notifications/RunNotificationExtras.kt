package com.gbot.notifications

import android.os.Bundle

/** What the app reads when a status notification is tapped or muted. */
internal fun notificationExtras(run: RunRecord) = Bundle().apply {
  if (run.status == "completed") putString(GBotNotificationService.EXTRA_RUN_ID, run.runId)
  putString("gbot.spaceId", run.spaceId)
  putString("gbot.botId", run.botId)
  putString("gbot.threadId", run.threadId)
  // Muting keeps what asks the owner to act; the app reads this to tell them apart.
  putString(
    "kind",
    when (run.status) {
      "failed" -> "failure"
      "waiting_input" -> "help"
      "waiting_takeover" -> "takeover"
      else -> "completion"
    },
  )
  run.groupId?.takeIf(String::isNotBlank)?.let { putString("gbot.groupId", it) }
}
