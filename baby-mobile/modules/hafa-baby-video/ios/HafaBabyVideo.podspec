Pod::Spec.new do |s|
 s.name = 'HafaBabyVideo'
 s.version = '1.0.0'
 s.summary = 'Håfa Baby video export and background uploads'
 s.description = s.summary
 s.author = 'Shimizu Technology'
 s.homepage = 'https://shimizu-technology.com'
 s.license = { :type => 'MIT' }
 s.platforms = { :ios => '17.0' }
 s.source = { :git => '' }
 s.static_framework = true
 s.dependency 'ExpoModulesCore'
 s.frameworks = 'AVFoundation'
 s.swift_version = '5.9'
 s.source_files = '**/*.swift'
end
