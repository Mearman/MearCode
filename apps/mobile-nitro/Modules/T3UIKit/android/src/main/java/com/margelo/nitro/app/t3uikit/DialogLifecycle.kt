package com.margelo.nitro.app.t3uikit

import android.app.Dialog
import android.view.View
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.margelo.nitro.renderer.ActivityAttachment
import com.margelo.nitro.renderer.AndroidHost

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

/** Kept here because AndroidHost holds its attachments weakly. */
private val reopening = HashSet<ActivityAttachment>()

/**
 * For the dismiss listener of a dialog that belonged to [activity]: calls [show] in the Activity
 * that replaces it, and returns false when none does. Call it on the main thread.
 */
internal fun reopenIfRecreated(activity: FragmentActivity, show: () -> Unit): Boolean {
  if (!activity.isChangingConfigurations) return false
  if (runCatching { AndroidHost.activity }.isSuccess) {
    show()
    return true
  }
  // The new Activity is attached only once it is laid out.
  val attachment = object : ActivityAttachment {
    override fun onActivityAttached(activity: FragmentActivity) {
      if (reopening.remove(this)) show()
    }

    override fun onActivityDetached() {}
  }
  reopening.add(attachment)
  AndroidHost.register(attachment)
  return true
}
