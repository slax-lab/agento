Pod::Spec.new do |s|
  s.name = 'AgentoTransfer'
  s.version = '1.0.0'
  s.summary = 'Finish an in-flight attachment transfer on iOS'
  s.homepage = 'https://github.com/slax-lab/agento'
  s.license = 'MIT'
  s.author = 'Slax'
  s.source = { git: 'https://github.com/slax-lab/agento.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
