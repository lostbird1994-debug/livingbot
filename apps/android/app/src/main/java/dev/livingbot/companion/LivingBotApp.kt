package dev.livingbot.companion

import android.app.Application
import dev.livingbot.companion.state.Store

class LivingBotApp : Application() {
    lateinit var store: Store
        private set

    override fun onCreate() {
        super.onCreate()
        store = Store(this)
    }
}
