package dev.livingbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.livingbot.companion.data.Interaction
import dev.livingbot.companion.data.Snapshot
import dev.livingbot.companion.data.TaskItem
import dev.livingbot.companion.state.Store

private val activeStatuses = setOf("running", "queued", "waiting")

@Composable
fun ConversationListScreen(
    store: Store,
    onOpenChat: (String) -> Unit,
    onOpenApproval: (String) -> Unit,
) {
    val snapshot = store.snapshot
    if (snapshot == null) {
        Box(Modifier.fillMaxWidth().padding(top = 40.dp), contentAlignment = Alignment.Center) {
            Text("正在加载…", color = Ink3, fontSize = 14.sp)
        }
        return
    }

    val pending = snapshot.interactions.filter { it.status == "pending" || it.status == "answering" }

    val conversations = snapshot.conversations.sortedByDescending { conv ->
        val last = snapshot.lastMessages[conv.id]?.createdAt ?: 0L
        maxOf(conv.updatedAt, last)
    }

    Column(Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 8.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            Text(
                text = "会话",
                fontSize = 30.sp,
                fontWeight = FontWeight.SemiBold,
                color = Ink,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = "更换服务器",
                fontSize = 13.sp,
                color = Ink3,
                modifier = Modifier
                    .padding(bottom = 6.dp)
                    .clickable { store.disconnect() },
            )
        }

        if (pending.isNotEmpty()) {
            ApprovalBanner(snapshot = snapshot, pending = pending, onOpenApproval = onOpenApproval)
        }

        if (conversations.isEmpty()) {
            Box(Modifier.fillMaxWidth().padding(top = 48.dp), contentAlignment = Alignment.Center) {
                Text("还没有会话", color = Ink3, fontSize = 14.sp)
            }
        }

        LazyColumn(Modifier.fillMaxWidth()) {
            items(conversations, key = { it.id }) { conv ->
                val unread = conv.id in snapshot.unread
                val pendingHere = pending.firstOrNull { it.conversationId == conv.id }
                val running = snapshot.tasks.firstOrNull {
                    it.conversationId == conv.id && it.status in activeStatuses
                }
                val last = snapshot.lastMessages[conv.id]
                val time = formatListTime(maxOf(conv.updatedAt, last?.createdAt ?: 0L))

                ConversationRow(
                    snapshot = snapshot,
                    convId = conv.id,
                    time = time,
                    unread = unread,
                    pending = pendingHere,
                    running = running,
                    lastText = last?.text,
                    onClick = { onOpenChat(conv.id) },
                )
            }
        }
    }
}

@Composable
private fun ApprovalBanner(
    snapshot: Snapshot,
    pending: List<Interaction>,
    onOpenApproval: (String) -> Unit,
) {
    val first = pending.first()
    val name = snapshot.conversationName(first.conversationId)
    val more = if (pending.size > 1) "（还有 ${pending.size - 1} 个）" else ""

    Row(
        modifier = Modifier
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .fillMaxWidth()
            .clip(androidx.compose.foundation.shape.RoundedCornerShape(14.dp))
            .background(AmberBg)
            .clickable { onOpenApproval(first.id) }
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        StatusDot(AmberDot, size = 8)
        Spacer(Modifier.width(10.dp))
        Text(
            text = "${snapshot.botNameForConversation(first.conversationId)} 在等一个审批$more",
            color = Amber,
            fontSize = 14.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text("›", color = Amber, fontSize = 18.sp)
    }
    Spacer(Modifier.height(4.dp))
}

private fun Snapshot.botNameForConversation(conversationId: String): String {
    val conv = conversations.firstOrNull { it.id == conversationId } ?: return "有人"
    val bot = conv.botIds.firstOrNull()?.let { id -> bots.firstOrNull { it.id == id } }
    return bot?.name ?: conv.title ?: "有人"
}

@Composable
private fun ConversationRow(
    snapshot: Snapshot,
    convId: String,
    time: String,
    unread: Boolean,
    pending: Interaction?,
    running: TaskItem?,
    lastText: String?,
    onClick: () -> Unit,
) {
    val conv = snapshot.conversations.firstOrNull { it.id == convId } ?: return
    val botId = conv.botIds.firstOrNull()
    val bot = botId?.let { id -> snapshot.bots.firstOrNull { it.id == id } }
    val name = conv.title ?: bot?.name ?: "会话"

    Column(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            BotAvatar(name = name)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = name,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (unread) {
                        Box(
                            Modifier
                                .width(9.dp)
                                .height(9.dp)
                                .clip(CircleShape)
                                .background(Blue),
                        )
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(time, fontSize = 12.sp, color = Ink3)
                }
                Spacer(Modifier.height(3.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    when {
                        pending != null -> {
                            StatusDot(AmberDot)
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = "等你决定 · ${singleLinePreview(pending.title, 24)}",
                                fontSize = 14.sp,
                                color = Ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        running != null -> {
                            StatusDot(Green, breathing = true)
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = "正在 · ${singleLinePreview(running.title.ifBlank { "处理中" }, 24)}",
                                fontSize = 14.sp,
                                color = Ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        lastText != null -> {
                            Text(
                                text = singleLinePreview(lastText, 40),
                                fontSize = 14.sp,
                                color = Ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        else -> {
                            Text("还没有消息", fontSize = 14.sp, color = Ink3)
                        }
                    }
                }
            }
        }
    }
    Box(
        Modifier
            .padding(start = 76.dp, end = 20.dp)
            .fillMaxWidth()
            .height(1.dp)
            .background(Line),
    )
}
