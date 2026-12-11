import AuthenticationServices
import Foundation
import LocalAuthentication
import NekkoKit
import UIKit

/// The iPhone's side of the Nekko Cloud account passkey (#4648, decision 0176): the system's
/// platform credential provider for the relying party `nekkoagent.com`, which the
/// `webcredentials:nekkoagent.com` associated domain (NekkoNative.entitlements) and the
/// apple-app-site-association file on the website tie to this app. The server makes the
/// challenge and checks the answer; this only asks the system and hands the credential back,
/// and the request and response shapes are in NekkoKit's `PasskeyMapping`.
///
/// Registration and assertion are not browser-style, so the origin the system writes into
/// `clientDataJSON` is `https://nekkoagent.com`, which the server already accepts.
///
/// Not run against a real device ceremony yet: simulators have no iCloud Keychain passkeys.
@MainActor
final class SystemPasskeys: NSObject, PasskeyAuthorizer {
    private var pending: CheckedContinuation<ASAuthorization, Error>?
    private var controller: ASAuthorizationController?

    /// What unlocks this iPhone, in the offer's wording ("you can use your Face ID").
    static var unlock: PasskeyCopy.Unlock {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else { return .screenLock }
        switch context.biometryType {
        case .faceID: return .faceID
        case .touchID: return .touchID
        default: return .screenLock
        }
    }

    /// Whether to show passkey controls at all. Every iPhone this app runs on (iOS 17) can.
    static var supported: Bool { true }

    func register(_ request: PasskeyRegistrationRequest) async throws -> PasskeyRegistrationResult {
        let r = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: request.rpId)
            .createCredentialRegistrationRequest(challenge: request.challenge, name: request.userName, userID: request.userId)
        r.userVerificationPreference = .required
        r.attestationPreference = ASAuthorizationPublicKeyCredentialAttestationKind.none
        let auth = try await perform(r, autofill: false)
        guard let c = auth.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration, let attestation = c.rawAttestationObject else {
            throw CloudError(message: "This iPhone made a passkey Nekko Cloud can't use. Try again.")
        }
        return PasskeyRegistrationResult(credentialId: c.credentialID, clientDataJSON: c.rawClientDataJSON, attestationObject: attestation)
    }

    func assert(_ request: PasskeyAssertionRequest, autofill: Bool) async throws -> PasskeyAssertionResult {
        let r = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: request.rpId)
            .createCredentialAssertionRequest(challenge: request.challenge)
        r.userVerificationPreference = .required
        if !request.allowed.isEmpty { r.allowedCredentials = request.allowed.map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) } }
        let auth = try await perform(r, autofill: autofill)
        guard let a = auth.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion, let data = a.rawAuthenticatorData else {
            throw CloudError(message: "That passkey didn't answer in a way Nekko Cloud can check. Use your email code instead.")
        }
        return PasskeyAssertionResult(credentialId: a.credentialID, clientDataJSON: a.rawClientDataJSON, authenticatorData: data,
                                      signature: a.signature, userId: a.userID)
    }

    /// Ends a waiting AutoFill request (the email field went away, or the button took over).
    func cancel() {
        controller?.cancel()
        pending?.resume(throwing: PasskeyCancelled())
        pending = nil
        controller = nil
    }

    private func perform(_ request: ASAuthorizationRequest, autofill: Bool) async throws -> ASAuthorization {
        // One ceremony at a time: a second ask ends the first.
        cancel()
        do {
            return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<ASAuthorization, Error>) in
                pending = cont
                let c = ASAuthorizationController(authorizationRequests: [request])
                c.delegate = self
                c.presentationContextProvider = self
                controller = c
                if autofill { c.performAutoFillAssistedRequests() } else { c.performRequests() }
            }
        } catch let e as ASAuthorizationError {
            throw Self.failure(e)
        }
    }

    /// iOS's refusal in plain words. A closed sheet is no error at all.
    static func failure(_ e: ASAuthorizationError) -> Error {
        switch e.code {
        case .canceled: return PasskeyCancelled()
        case .notInteractive: return CloudError(message: "Open Nekko Agent and try again.")
        default: return CloudError(message: "This iPhone couldn't use a passkey just now. Use your email code instead.")
        }
    }

    private func finish(_ result: Result<ASAuthorization, Error>) {
        let c = pending
        pending = nil
        controller = nil
        c?.resume(with: result)
    }
}

extension SystemPasskeys: ASAuthorizationControllerDelegate {
    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        MainActor.assumeIsolated { finish(.success(authorization)) }
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        MainActor.assumeIsolated { finish(.failure(error)) }
    }
}

extension SystemPasskeys: ASAuthorizationControllerPresentationContextProviding {
    nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            if let key = scenes.flatMap(\.windows).first(where: \.isKeyWindow) { return key }
            if let scene = scenes.first { return ASPresentationAnchor(windowScene: scene) }
            return ASPresentationAnchor()
        }
    }
}
