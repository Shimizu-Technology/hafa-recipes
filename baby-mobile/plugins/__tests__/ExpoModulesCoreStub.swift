import Foundation

// Just enough of ExpoModulesCore's public API (SDK 57) for plugins/baby-dictation.test.mjs to typecheck
// HafaBabyDictationModule.swift without a native build. The signatures copy expo-modules-core/ios: Api/Factories
// (Function, AsyncFunction, Name, Events, OnStartObserving, OnStopObserving), Core/Modules (Module, BaseModule,
// ModuleDefinitionBuilder) and Core/Exceptions/Exception.swift. Nothing here runs.

public protocol AnyArgument {}
extension String: AnyArgument {}
extension Bool: AnyArgument {}
extension Int: AnyArgument {}
extension Double: AnyArgument {}
extension URL: AnyArgument {}
extension Array: AnyArgument {}
extension Dictionary: AnyArgument {}
extension Optional: AnyArgument {}

public protocol AnyDefinition {}
public struct Definition: AnyDefinition {}
public struct ModuleDefinition {
  public init(definitions: [AnyDefinition]) {}
}

@resultBuilder
public struct ModuleDefinitionBuilder {
  public static func buildBlock(_ definitions: AnyDefinition...) -> ModuleDefinition { ModuleDefinition(definitions: definitions) }
}

public final class AppContext {}

public protocol AnyModule: AnyObject, AnyArgument {
  init(appContext: AppContext)
  @ModuleDefinitionBuilder
  func definition() -> ModuleDefinition
}

open class BaseModule {
  public private(set) weak var appContext: AppContext?
  required public init(appContext: AppContext) { self.appContext = appContext }
  public func sendEvent(_ eventName: String, _ body: [String: Any?] = [:]) {}
}
public typealias Module = AnyModule & BaseModule

public func Name(_ name: String) -> AnyDefinition { Definition() }
public func Events(_ names: String...) -> AnyDefinition { Definition() }
public func OnStartObserving(_ event: String? = nil, @_implicitSelfCapture _ closure: @escaping () -> Void) -> AnyDefinition { Definition() }
public func OnStopObserving(_ event: String? = nil, @_implicitSelfCapture _ closure: @escaping () -> Void) -> AnyDefinition { Definition() }

public func Function<R>(_ name: String, @_implicitSelfCapture _ closure: @escaping () throws -> R) -> AnyDefinition { Definition() }
public func Function<R, A0: AnyArgument, each A: AnyArgument>(
  _ name: String, @_implicitSelfCapture _ closure: @escaping (A0, repeat each A) throws -> R
) -> AnyDefinition { Definition() }

public func AsyncFunction<R>(_ name: String, @_implicitSelfCapture _ closure: @escaping () throws -> R) -> AnyDefinition { Definition() }
public func AsyncFunction<R, A0: AnyArgument, each A: AnyArgument>(
  _ name: String, @_implicitSelfCapture _ closure: @escaping (A0, repeat each A) throws -> R
) -> AnyDefinition { Definition() }

public func AsyncFunction<R>(
  _ name: String,
  @_inheritActorContext @_implicitSelfCapture _ closure: sending @escaping @Sendable () async throws -> sending R
) -> AnyDefinition { Definition() }
public func AsyncFunction<R, A0: AnyArgument, each A: AnyArgument>(
  _ name: String,
  @_inheritActorContext @_implicitSelfCapture _ closure: sending @escaping @Sendable (A0, repeat each A) async throws -> sending R
) -> AnyDefinition { Definition() }

open class Exception: Error, @unchecked Sendable {
  public init(name: String, description: String, code: String? = nil, file: String = #fileID, line: UInt = #line, function: String = #function) {}
}
