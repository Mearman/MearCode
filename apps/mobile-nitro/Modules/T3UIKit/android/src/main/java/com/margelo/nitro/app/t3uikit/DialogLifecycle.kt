package com.margelo.nitro.app.t3uikit

import android.app.Dialog
import android.view.View
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

/**
 * Dismisses the shown dialog when its Activity is destroyed, as a rotation or theme change does.
 * Android would take only the window away, and whoever waits for the dismiss listener would wait on.
 */
internal fun Dialog.dismissWith(activity: LifecycleOwner) {
  val lifecycle = activity.lifecycle
  val observer = object : DefaultLifecycleObserver {
    override fun onDestroy(owner: LifecycleOwner) = dismiss()
  }
  lifecycle.addObserver(observer)
  window?.decorView?.addOnAttachStateChangeListener(
    object : View.OnAttachStateChangeListener {
      override fun onViewAttachedToWindow(v: View) {}

      override fun onViewDetachedFromWindow(v: View) {
        lifecycle.removeObserver(observer)
      }
    },
  )
}
