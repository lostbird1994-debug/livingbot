package dev.livingbot.companion

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import dev.livingbot.companion.ui.App
import dev.livingbot.companion.ui.LivingBotTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = (application as LivingBotApp).store
        // 方便自动化/调试：adb 启动时可以用 --es url ... --es token ... 直接带上连接信息
        val url = intent?.getStringExtra("url")
        val token = intent?.getStringExtra("token")
        if (!url.isNullOrBlank() && !token.isNullOrBlank()) {
            store.connect(url, token)
        }
        setContent {
            LivingBotTheme {
                App(store)
            }
        }
    }
}
