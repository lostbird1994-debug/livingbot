package dev.livingbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.livingbot.companion.state.Store

@Composable
fun ConnectScreen(store: Store) {
    var url by remember { mutableStateOf(store.savedUrl) }
    var token by remember { mutableStateOf("") }
    val loading = store.boot === dev.livingbot.companion.state.Boot.Loading

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.White)
            .imePadding()
            .padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text("LivingBot 随身", fontSize = 28.sp, fontWeight = FontWeight.SemiBold, color = Ink)
        Spacer(Modifier.height(8.dp))
        Text(
            "连上你 Mac 上的 LivingBot，出门也能回消息、点审批、看任务。",
            fontSize = 14.sp,
            color = Ink2,
            lineHeight = 20.sp,
        )
        Spacer(Modifier.height(28.dp))

        FieldLabel("服务器地址")
        InputField(
            value = url,
            placeholder = "http://192.168.1.10:52426",
            keyboardType = KeyboardType.Uri,
            onValueChange = { url = it },
        )
        Spacer(Modifier.height(16.dp))

        FieldLabel("连接令牌")
        InputField(
            value = token,
            placeholder = "粘贴 workbench-endpoint.json 里的 token",
            keyboardType = KeyboardType.Password,
            onValueChange = { token = it },
        )

        store.connectError?.let { error ->
            Spacer(Modifier.height(12.dp))
            Text(error, color = Red, fontSize = 13.sp, lineHeight = 18.sp)
        }

        Spacer(Modifier.height(20.dp))

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .clip(RoundedCornerShape(15.dp))
                .background(if (loading) Ink.copy(alpha = 0.55f) else Ink)
                .clickable(enabled = !loading) { store.connect(url, token) },
            contentAlignment = androidx.compose.ui.Alignment.Center,
        ) {
            Text(
                text = if (loading) "正在连接…" else "连接",
                color = Color.White,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }

        Spacer(Modifier.height(22.dp))
        Text(
            "令牌在 Mac 的这个文件里：\n~/Library/Application Support/LivingBot 2/data/workbench-endpoint.json",
            fontSize = 12.sp,
            lineHeight = 18.sp,
            color = Ink3,
        )
    }
}

@Composable
private fun FieldLabel(text: String) {
    Text(text, fontSize = 12.sp, color = Ink3, fontWeight = FontWeight.Medium)
    Spacer(Modifier.height(6.dp))
}

@Composable
private fun InputField(
    value: String,
    placeholder: String,
    keyboardType: KeyboardType,
    onValueChange: (String) -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(50.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(SurfaceGrey)
            .padding(horizontal = 16.dp),
        contentAlignment = androidx.compose.ui.Alignment.CenterStart,
    ) {
        if (value.isEmpty()) {
            Text(placeholder, color = Ink3, fontSize = 15.sp)
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(color = Ink, fontSize = 15.sp),
            cursorBrush = SolidColor(Ink),
            keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
