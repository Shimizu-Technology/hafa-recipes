import { expect, it } from "vitest";
import patchScript from "./patch-expo-updates.cjs";

const { patchExpoUpdates } = patchScript;

const original = `  public static func overrideConfiguration(configuration: [String: Any]?) {
    if _sharedInstance != nil {
      fatalError("The method should be called before AppController.initializeWithoutStarting()")
    }
    let result = UpdatesConfig.getUpdatesConfigurationValidationResult(mergingOtherDictionary: configuration)
  }
`;

it("installs the disabled controller and returns before validating the rest of the override", () => {
  const patched = patchExpoUpdates(original);

  expect(patched).toContain(`    if configuration?[UpdatesConfig.EXUpdatesConfigEnabledKey] as? Bool == false {
      let controller = DisabledAppController(error: nil)
      _sharedInstance = controller
      UpdatesControllerRegistry.sharedInstance.controller = controller
      return
    }
    let result = UpdatesConfig.getUpdatesConfigurationValidationResult`);
});

it("leaves a previously patched controller unchanged", () => {
  const patched = patchExpoUpdates(original);
  expect(patchExpoUpdates(patched)).toBe(patched);
});

it("fails when the SDK's override anchor drifts", () => {
  const drifted = original.replace("if _sharedInstance != nil", "if isInitialized()");
  expect(() => patchExpoUpdates(drifted)).toThrow("Expo Updates changed its iOS override");
});
