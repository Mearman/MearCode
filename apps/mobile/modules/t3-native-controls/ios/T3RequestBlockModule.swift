import ExpoModulesCore

public final class T3RequestBlockModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3RequestBlock")

    AsyncFunction("read") { (address: String, localNetwork: Bool) async -> String? in
      await T3RequestBlock.read(address: address, localNetwork: localNetwork)
    }
  }
}
