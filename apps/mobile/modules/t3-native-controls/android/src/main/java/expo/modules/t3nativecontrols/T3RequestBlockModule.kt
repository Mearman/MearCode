package expo.modules.t3nativecontrols

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class T3RequestBlockModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3RequestBlock")

    // The second argument says that the address may be on the local network, which only iOS uses.
    AsyncFunction("read").Coroutine { address: String, _: Boolean ->
      withContext(Dispatchers.IO) { T3RequestBlock.read(address) }
    }
  }
}
